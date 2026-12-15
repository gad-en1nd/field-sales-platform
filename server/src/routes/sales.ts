// 销售端：路线、到店打卡、门头照、录音、拜访清单、我的记录、上报新店。
// 手机可能离线：打卡、上报、录音块都带客户端生成的 clientId，重复提交返回同一条（幂等）；照片先传、打卡后到。
import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, notInArray, or, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { hiddenFrom, historicalAnswers, visitCutoff } from "../access/visits.ts";
import { openAt } from "../access/actor.ts";
import { audit } from "../access/audit.ts";
import { type Actor, canCheckin, canEditCheckin, canReportStore, canViewCheckin, canViewContact } from "../access/policy.ts";
import { actorOf, deny, HttpError, notFound } from "../app.ts";
import type { Db } from "../db/client.ts";
import {
  checkin, checkinEdit, city, cooldown, dayLog, district, districtOwner, handover, ledgerPeriod, photo, plan, planItem, recording, salesperson, store, storeMonth, storeReport,
  storeTagMonth, userRole,
} from "../db/schema/index.ts";
import { abnormalPhotoTime, afterText, BACKFILL_DAYS, CLOCK_SKEW_MAX_MS, FUTURE_TOLERANCE_MS, cooldownOf, DAY_MS as DAY, GAP_REASONS, inBoundary, MEET_NEW, RES_CUST, RES_NEW, REQUIRED_WHEN_MET, reviewFlags, type Rules, SIMILAR_STORE_M, similarName } from "../domain/checkin.ts";
import { nextCode } from "../domain/codes.ts";
import { ensurePlan, lockSp, quotaOf } from "../domain/plan.ts";
import { meters } from "../domain/report.ts";
import { reviewStatusAt } from "../domain/review.ts";
import { getSetting } from "../domain/settings.ts";
import { asOf, isoWeekday, mondayAt, ymd } from "../domain/week.ts";
import {
  assemble, chunksOf, dropAssembly, dropChunks, missingChunks, RECORDING_ACTIVE, RECORDING_ACTIVE_PER_USER,
  RECORDING_CHUNK_BYTES, RECORDING_CHUNKS, RECORDING_IDLE_MS, RECORDING_SECONDS, saveChunk,
} from "../media/audio.ts";
import { consumePhotos, issuePhotoUpload, PHOTO_EXT } from "../media/photo-upload.ts";
import { mediaEnvironment, mediaStore } from "../media/store.ts";
import { ACTIVE_COOP, handoverStatus, tagMonth } from "./areas.ts";
import { liveItems, moveItem, nextOpen, removeItem, restoreItem, rewrite, routePlan, type Week, weekOf } from "./plan.ts";
import { freezeDays, frozenWeek, idsToNames, loadWeek } from "./report.ts";

/** 到期日由触发器按拍摄 / 录制与入库日期中较晚的一天起算，这里只占位。 */
const EXPIRES = sql`current_date`;
const tx = <T>(db: Db, f: (t: Db) => Promise<T>) => db.transaction((t) => f(t as unknown as Db));
const dayStart = (d: string) => new Date(`${d}T00:00:00+08:00`);
const FORM_KEYS = ["contact_name", "contact", "milk", "vol", "src", "need"];
const filled = (v: unknown) => Array.isArray(v) ? v.length > 0 : !!(v && String(v).trim());

async function lockClientId(t: Db, scope: string, id: string) {
  await t.execute(sql`select pg_advisory_xact_lock(hashtextextended(${scope + ":" + id}, 0))`);
}

/** 当前身份必须是销售，返回销售档案和城市 */
async function mine(db: Db, req: FastifyRequest) {
  const a = actorOf(req);
  if (a.role !== "sales" || a.salespersonId == null) throw deny("只有销售能用销售端");
  const [r] = await db.select({ sp: salesperson, c: city }).from(salesperson).innerJoin(city, eq(city.id, salesperson.cityId)).where(eq(salesperson.id, a.salespersonId));
  if (!r || !a.cityIds.includes(r.sp.cityId)) throw deny();
  return { a, sp: r.sp, c: r.c };
}

export async function salesRules(db: Db): Promise<Rules & { autoDays: number }> {
  const v = async (k: Parameters<typeof getSetting>[1]) => (await getSetting(db, k)).value;
  const [radius, accMax, tripKm, tripKmh, photoMin, lateHours, cooldownDays, autoDays] = await Promise.all([
    v("checkin_radius_m"), v("accuracy_max_m"), v("trip_km"), v("trip_kmh"), v("photo_gap_min"), v("late_upload_hours"), v("cooldown_days"), v("review_auto_days"),
  ]);
  return { radius, accMax, tripKm, tripKmh, photoMin, lateHours, cooldownDays, autoDays };
}

/** 门店此刻是不是已合作（最新账本月的合作标签） */
async function coopOf(db: Db, s: { id: number; cityId: number }) {
  const m = await tagMonth(db, s.cityId);
  if (!m) return null;
  const [t] = await db.select({ v: storeTagMonth.value }).from(storeTagMonth)
    .where(and(eq(storeTagMonth.storeId, s.id), eq(storeTagMonth.month, m), eq(storeTagMonth.tagKey, "coop")));
  return (t?.v as string | undefined) ?? null;
}

const fixSchema = z.object({
  lng: z.number().min(70).max(140), lat: z.number().min(15).max(55),
  rawLng: z.number().nullable(), rawLat: z.number().nullable(), rawCrs: z.enum(["wgs84", "gcj02"]),
  accuracy: z.number().min(0).max(100_000).nullable(),
}).nullable();
const photoSchema = z.object({ id: z.uuid(), takenAt: z.coerce.date().nullable(), source: z.enum(["live", "picker"]), size: z.number().int().min(0).optional() });
const answersSchema = z.record(z.string(), z.union([z.string().max(200), z.array(z.string().max(40)).max(20)]));
const visitSchema = z.object({
  result: z.string(), gapReason: z.string().nullable().optional(), promisedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  note: z.string().max(500).nullable().optional(), answers: answersSchema.default({}),
});

/** 只留清单里有的键，去掉空值 */
const cleanAnswers = (a: Record<string, unknown>) => Object.fromEntries(Object.entries(a)
  .filter(([k]) => FORM_KEYS.includes(k))
  .map(([k, v]) => [k, Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))] : String(v).trim()])
  .filter(([, v]) => filled(v)));

/** 结果、断档原因、必填项。lane：这家店本周计划卡的泳道 */
function checkVisit(v: Omit<z.infer<typeof visitSchema>, "answers"> & { answers: Record<string, unknown> }, coop: string | null, lane: string | null, preserveContact = false) {
  const isCust = !!coop && ACTIVE_COOP.includes(coop);
  const ok = (isCust ? RES_CUST : RES_NEW) as readonly string[];
  if (!ok.includes(v.result)) throw new HttpError(400, "bad_request", isCust ? "已合作客户只选“见到 / 没见到负责人”" : "拜访结果不在选项里");
  if (lane === "1" && v.result === "c_met" && !v.gapReason) throw new HttpError(400, "bad_request", "保供客户见到负责人要选保供预警原因");
  if (v.gapReason && !(GAP_REASONS as readonly string[]).includes(v.gapReason)) throw new HttpError(400, "bad_request", "保供预警原因不在选项里");
  const answers = cleanAnswers(v.answers);
  if (!isCust && MEET_NEW.includes(v.result)) {
    const miss = REQUIRED_WHEN_MET.filter(([k]) => !(preserveContact && k.startsWith("contact")) && !filled(answers[k])).map(([, n]) => n);
    if (miss.length) throw new HttpError(400, "bad_request", `见到负责人要填：${miss.join("、")}`);
  }
  return {
    answers, gapReason: v.result === "c_met" ? v.gapReason ?? null : null,
    promisedDate: v.result === "follow" ? v.promisedDate ?? null : null, note: v.note?.trim() || null,
  };
}

/** 此前（不含 date 当天）这家店连续几次没见到负责人：只看每天合并后的那次、驳回的不算 */
async function absentBefore(db: Db, storeId: number, date: string) {
  const rows = await db.select({ r: checkin.result }).from(checkin)
    .where(and(eq(checkin.storeId, storeId), isNull(checkin.mergedIntoId), ne(checkin.reviewStatus, "驳回"), lt(checkin.deviceTime, dayStart(date))))
    .orderBy(desc(checkin.deviceTime)).limit(5);
  let n = 0;
  for (const x of rows) { if (x.r !== "absent") break; n++; }
  return n;
}

/**
 * 同店同日合并：同一个人同一家店同一天的打卡，结果以最后一次（手机时间）为准。
 * 其余的 merged_into_id 指向最后那条，冷却只留最后那条的；返回最后那条。
 */
async function rebaseDay(t: Db, storeId: number, spId: number, date: string, rules: Rules, now: Date) {
  const xs = await t.select().from(checkin).where(and(eq(checkin.storeId, storeId), eq(checkin.salespersonId, spId), ne(checkin.reviewStatus, "驳回"),
    gte(checkin.deviceTime, dayStart(date)), lt(checkin.deviceTime, new Date(dayStart(date).getTime() + DAY)))).orderBy(asc(checkin.deviceTime), asc(checkin.id));
  const head = xs.at(-1);
  if (!head) return null;
  for (const x of xs.slice(0, -1)) {
    if (x.mergedIntoId !== head.id) await t.update(checkin).set({ mergedIntoId: head.id }).where(eq(checkin.id, x.id));
    await t.update(cooldown).set({ revokedAt: now }).where(and(eq(cooldown.sourceCheckinId, x.id), isNull(cooldown.revokedAt)));
  }
  if (head.mergedIntoId) await t.update(checkin).set({ mergedIntoId: null }).where(eq(checkin.id, head.id));
  const [has] = await t.select({ id: cooldown.id }).from(cooldown).where(and(eq(cooldown.sourceCheckinId, head.id), isNull(cooldown.revokedAt)));
  const want = head.result ? cooldownOf(head.result, await absentBefore(t, storeId, date), rules) : null;
  if (!has && want) await t.insert(cooldown).values({ storeId, until: ymd(new Date(head.deviceTime.getTime() + want.days * DAY)), reason: want.reason, sourceCheckinId: head.id });
  return head;
}

/** 门店已关 / 搬走：直接下线，不等月度更新（运营可在月度更新里撤销） */
async function closeStore(t: Db, a: Actor, s: typeof store.$inferSelect, now: Date, sourceCheckinId: number) {
  if (s.status !== "在营" && s.status !== "疑似关店") return;
  await t.update(store).set({ status: "下线", offlineReason: "销售报关店", offlineAt: now }).where(eq(store.id, s.id));
  await audit(t, a, { table: "store", rowId: s.id, action: "update", before: { status: s.status },
    after: { status: "下线", offlineReason: "销售报关店", offlineAt: now, sourceCheckinId }, note: "销售打卡报关店" });
}

/** 本周（按手机时间那周）这家店的计划卡 */
export async function cardFor(db: Db, spId: number, storeId: number, at: Date) {
  const [pi] = await db.select({ id: planItem.id, status: planItem.status, lane: planItem.lane, monday: plan.weekMonday }).from(planItem)
    .innerJoin(plan, eq(plan.id, planItem.planId))
    .where(and(eq(plan.salespersonId, spId), eq(plan.weekMonday, ymd(mondayAt(at))), eq(plan.status, "已发布"), eq(planItem.storeId, storeId), notInArray(planItem.status, ["跳过", "失效"])))
    .limit(1);
  return pi ?? null;
}

/** 能不能在这家店打卡 / 录音：自己片区的，或者排进了自己那一周计划的（销售可自己排计划、本城任意门店） */
export async function canCheckinHere(db: Db, a: Actor, s: { id: number; cityId: number; districtId: number | null }, at = new Date()) {
  if (canCheckin(a, s)) return true;
  if (a.role !== "sales" || a.salespersonId == null || !a.cityIds.includes(s.cityId)) return false;
  return !!(await cardFor(db, a.salespersonId, s.id, at));
}

async function summary(db: Db, c: typeof checkin.$inferSelect, rules: Rules & { autoDays: number }, lane: string | null) {
  const [cd] = await db.select({ until: cooldown.until, reason: cooldown.reason }).from(cooldown).where(and(eq(cooldown.sourceCheckinId, c.id), isNull(cooldown.revokedAt)));
  const date = ymd(c.deviceTime);
  return {
    code: c.code, review: reviewStatusAt(c, rules.autoDays), flags: c.reviewFlags, inPlan: c.inPlan, distanceM: c.distanceM,
    cooldown: cd ?? null,
    after: c.result ? afterText(c.result, { lane, gapReason: c.gapReason, promisedDate: c.promisedDate, absentBefore: await absentBefore(db, c.storeId, date), cooldownDays: rules.cooldownDays }) : "",
  };
}

const weekView = (w: Week) => ({ monday: w.monday, dates: [0, 1, 2, 3, 4, 5, 6].map((d) => ymd(new Date(w.mon.getTime() + d * DAY))), today: w.current ? w.from : -1 });

/** 计划卡给销售看的样子（路线页、排计划页共用）；看不到的店不出 */
async function itemsView(db: Db, a: Actor, planId: number, w: Week, names: Map<number, string>, ledgerEnd: string | null | undefined) {
  let xs = await liveItems(db, planId, w);
  const sids = xs.map((x) => x.it.storeId).concat(-1);
  const ss = await db.select({ s: store, dn: district.name }).from(store).leftJoin(district, eq(district.id, store.districtId)).where(inArray(store.id, sids));
  const visible = new Set<number>();
  for (const { s } of ss) if (!(await hiddenFrom(db, a, s))) visible.add(s.id);
  xs = xs.filter(({ it }) => visible.has(it.storeId));
  const paused = new Set((await db.selectDistinctOn([storeMonth.storeId], { s: storeMonth.storeId, p: storeMonth.paused }).from(storeMonth)
    .where(inArray(storeMonth.storeId, sids)).orderBy(storeMonth.storeId, desc(storeMonth.month))).filter((x) => x.p).map((x) => x.s));
  return xs.map(({ it, day, disp, doneDay, review }) => {
    const s = ss.find((x) => x.s.id === it.storeId)!;
    return { id: it.id, store: { code: s.s.code, name: s.s.name, lng: s.s.lng, lat: s.s.lat, district: s.dn, status: s.s.status, paused: paused.has(s.s.id) },
      lane: it.lane, reason: asOf(it.reason, ledgerEnd), source: it.source, salesEdit: it.salesEdit, fromSp: it.fromSpId ? names.get(it.fromSpId) ?? null : null,
      carried: !!it.carriedFromItemId && it.source !== "交接", day, disp, seq: it.seq, done: doneDay != null ? { day: doneDay, review } : null };
  });
}

export const salesRoutes = (db: Db) => async (app: FastifyInstance) => {
  // 录音块是原始二进制（audio/webm、audio/mp4…）
  app.addContentTypeParser(/^(audio\/|application\/octet-stream)/, { parseAs: "buffer", bodyLimit: RECORDING_CHUNK_BYTES }, (_req, body, done) => done(null, body));

  // ───── 路线：本周已发布的计划，懒判断补做发布 / 结算 / 生成
  app.get("/api/sales/home", async (req) => {
    const { a, sp, c } = await mine(db, req);
    const now = new Date(), w = weekOf("cur", now);
    const p = await tx(db, (t) => ensurePlan(t, c.id, sp.id, w.monday, now));
    const names = new Map((await db.select({ id: salesperson.id, name: salesperson.name }).from(salesperson).where(eq(salesperson.cityId, c.id))).map((x) => [x.id, x.name]));
    const areas = a.ownDistrictIds.length ? await db.select({ code: district.code, name: district.name }).from(district).where(inArray(district.id, a.ownDistrictIds)).orderBy(district.code) : [];
    const hs = await db.select({ h: handover, dn: district.name }).from(handover).innerJoin(district, eq(district.id, handover.districtId))
      .where(and(or(eq(handover.fromSpId, sp.id), eq(handover.toSpId, sp.id)), ne(handover.status, "已撤销"), gte(handover.effectiveAt, w.mon)));
    const rules = await salesRules(db);
    const [lp] = await db.select({ end: ledgerPeriod.periodEnd }).from(ledgerPeriod).where(eq(ledgerPeriod.cityId, c.id));
    const today = ymd(now);
    const candidates = await db.select({ r: recording, s: store }).from(recording).innerJoin(store, eq(store.id, recording.storeId))
      .where(and(eq(recording.salespersonId, sp.id), eq(recording.visitDate, today))).orderBy(asc(recording.startedAt));
    const recs = [], cutoffs = new Map<number | null, Date | null>();
    for (const { r, s } of candidates) {
      if (await hiddenFrom(db, a, s)) continue;
      if (!cutoffs.has(s.districtId)) cutoffs.set(s.districtId, await visitCutoff(db, a, s, now));
      if (canViewCheckin(a, s, { salespersonId: r.salespersonId, deviceTime: r.startedAt }, cutoffs.get(s.districtId), now)) {
        recs.push({ r, code: s.code });
      }
    }
    return {
      me: { code: sp.code, name: sp.name, color: sp.color, avatarChar: sp.avatarChar }, city: { code: c.code, name: c.name },
      areas, rules,
      handovers: hs.map(({ h, dn }) => ({ code: h.code, district: dn, mode: h.mode, status: handoverStatus(h, now), effectiveAt: h.effectiveAt, movedCards: h.movedCards,
        from: h.fromSpId ? names.get(h.fromSpId) ?? null : null, to: h.toSpId ? names.get(h.toSpId) ?? null : null, out: h.fromSpId === sp.id })),
      week: { ...weekView(w), nextOpen: nextOpen(now) },
      quota: await quotaOf(db, sp.id, w.monday),
      plan: p && p.status === "已发布" ? { publishedAt: p.publishedAt, items: await itemsView(db, a, p.id, w, names, lp?.end) } : null,
      recToday: recs.map(({ r, code }) => ({ clientId: r.clientId, store: code, startedAt: r.startedAt, durationS: r.durationS, status: r.status, interrupted: r.interrupted })),
    };
  });

  // 搜索门店（销售端顶部搜索框）：本城、看得到的，本人片区排前，最多 20 家
  app.get("/api/sales/search", async (req) => {
    const { a, c } = await mine(db, req);
    const q = z.object({ q: z.string().trim().min(1).max(40) }).parse(req.query).q;
    const like = `%${q.replace(/[%_\\]/g, (x) => `\\${x}`)}%`;
    const rows = await db.select({ s: store, dn: district.name }).from(store).leftJoin(district, eq(district.id, store.districtId))
      .where(and(eq(store.cityId, c.id), isNull(store.outsideCity), or(sql`${store.name} ilike ${like}`, sql`${store.address} ilike ${like}`), notInArray(store.status, ["驳回"])))
      .orderBy(sql`case when ${store.districtId} = any(${sql.raw(`array[${a.ownDistrictIds.concat(-1).join(",")}]::bigint[]`)}) then 0 else 1 end`, asc(store.id)).limit(60);
    const out = [];
    for (const r of rows) {
      if (await hiddenFrom(db, a, r.s)) continue;
      out.push({ code: r.s.code, name: r.s.name, address: r.s.address, district: r.dn, status: r.s.status, bizType: r.s.bizType, mine: canCheckin(a, r.s) });
      if (out.length >= 20) break;
    }
    return out;
  });

  // ───── 自己排计划：销售完全自己排本周计划，本城任意门店都能加；
  // 加的占当天名额，满了照样加、那天标超名额，不挤别的卡；即时生效，运营端标“销售添加 / 销售挪动”，运营仍可改
  /** 本周已发布的自己的计划（ensurePlan 里已锁住这位销售，免得和运营同时改） */
  // 下周草稿也归销售自己排：生成草稿后就能改，周一 0 点照常发布；运营同样能改
  async function myPlan(t: Db, req: FastifyRequest, week?: string) {
    const { a, sp, c } = await mine(t, req);
    const now = new Date(), w = weekOf(week, now);
    if (!w.current && !nextOpen(now)) throw new HttpError(409, "conflict", "下周草稿还没到生成的日子");
    const p = await ensurePlan(t, c.id, sp.id, w.monday, now);
    if (!p || (w.current && p.status !== "已发布")) throw new HttpError(409, "conflict", w.current ? "本周计划还没发布" : "下周还没有草稿");
    return { a, sp, c, now, w, p };
  }
  /** 卡属于自己本周或下周的计划才能改；往周的不能改 */
  async function myItem(t: Db, req: FastifyRequest) {
    const { a, sp } = await mine(t, req);
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const [row] = await t.select({ it: planItem, monday: plan.weekMonday }).from(planItem).innerJoin(plan, eq(plan.id, planItem.planId))
      .where(and(eq(planItem.id, id), eq(plan.salespersonId, sp.id)));
    if (!row) throw notFound("没有这张卡");
    const now = new Date(), week = row.monday === ymd(mondayAt(now)) ? "cur" : row.monday === ymd(mondayAt(now, 1)) ? "next" : null;
    if (!week) throw new HttpError(409, "conflict", "往周的计划不能改");
    const ctx = await myPlan(t, req, week);
    if (ctx.p.id !== row.it.planId) throw notFound("没有这张卡");
    const [it] = await t.select().from(planItem).where(eq(planItem.id, id)); // 锁住后重读
    return { ...ctx, it: it! };
  }
  const WEEK = z.enum(["cur", "next"]).optional();

  // 排计划页的下周（本周用 /api/sales/home）：到生成日前还没有草稿，open=false
  app.get("/api/sales/plan", async (req) => {
    const { week } = z.object({ week: WEEK }).parse(req.query);
    const { a, sp, c } = await mine(db, req);
    const now = new Date(), w = weekOf(week, now), open = w.current || nextOpen(now);
    const p = open ? await tx(db, (t) => ensurePlan(t, c.id, sp.id, w.monday, now)) : null;
    const names = new Map((await db.select({ id: salesperson.id, name: salesperson.name }).from(salesperson).where(eq(salesperson.cityId, c.id))).map((x) => [x.id, x.name]));
    const [lp] = await db.select({ end: ledgerPeriod.periodEnd }).from(ledgerPeriod).where(eq(ledgerPeriod.cityId, c.id));
    return {
      week: { ...weekView(w), current: w.current }, open, quota: await quotaOf(db, sp.id, w.monday),
      plan: p && (p.status === "已发布" || !w.current) ? { status: p.status, publishedAt: p.publishedAt, items: await itemsView(db, a, p.id, w, names, lp?.end) } : null,
    };
  });

  app.post("/api/sales/plan/items", async (req) => {
    const b = z.object({ store: z.string(), day: z.number().int().min(0).max(6), week: WEEK }).parse(req.body);
    return tx(db, async (t) => {
      const { a, c, sp, w, p } = await myPlan(t, req, b.week);
      if (b.day < w.from) throw new HttpError(409, "conflict", "今天以前的日子不能排");
      const [s] = await t.select().from(store).where(eq(store.code, b.store));
      if (!s || s.cityId !== c.id || s.outsideCity || await hiddenFrom(t, a, s)) throw notFound("没有这家门店");
      if (s.status !== "在营" && s.status !== "疑似关店") throw new HttpError(409, "conflict", "这家店不在营业");
      if (s.scale === "全国连锁") throw new HttpError(409, "conflict", "全国连锁店不排计划");
      const xs = await liveItems(t, p.id, w);
      if (xs.some((x) => x.it.storeId === s.id)) throw new HttpError(409, "conflict", "这家店已经在计划里");
      const [it] = await t.insert(planItem).values({ planId: p.id, storeId: s.id, lane: "m", reason: null, weekday: b.day + 1, seq: 0, source: "手动", salesEdit: "添加", createdBy: a.userId }).returning();
      const order = xs.filter((x) => x.disp <= b.day).map((x) => x.it.id).concat(it!.id, xs.filter((x) => x.disp > b.day).map((x) => x.it.id));
      await rewrite(t, [...xs.map((x) => x.it), it!], order);
      await audit(t, a, { table: "plan_item", rowId: it!.id, action: "insert", after: it, note: "销售自己添加" });
      const q7 = await quotaOf(t, sp.id, w.monday), n = xs.filter((x) => x.disp === b.day).length + 1;
      return { id: it!.id, day: b.day, over: n > q7[b.day]! };
    });
  });

  app.post("/api/sales/plan/items/:id/remove", async (req) => tx(db, async (t) => {
    const { a, it, p, w } = await myItem(t, req);
    return removeItem(t, a, it, p, w, "销售移出");
  }));

  app.post("/api/sales/plan/items/:id/restore", async (req) => tx(db, async (t) => {
    const { a, it, p } = await myItem(t, req);
    return restoreItem(t, a, it, p);
  }));

  // 挪卡：dir=±1 上下换顺序（到头再按挪到前后一天），day=d 挪到那天最后
  app.post("/api/sales/plan/items/:id/move", async (req) => {
    const b = z.union([z.object({ dir: z.union([z.literal(1), z.literal(-1)]) }), z.object({ day: z.number().int().min(0).max(6) })]).parse(req.body);
    const to = "dir" in b ? { dir: b.dir } : { day: b.day };
    return tx(db, async (t) => {
      const { a, it, p, w } = await myItem(t, req);
      const r = await moveItem(t, it, p, w, to);
      if (!it.salesEdit) await t.update(planItem).set({ salesEdit: "挪动" }).where(eq(planItem.id, it.id));
      await audit(t, a, { table: "plan_item", rowId: it.id, action: "update", before: { weekday: it.weekday, seq: it.seq }, after: { day: r.day + 1 }, note: "销售挪动" });
      return r;
    });
  });

  // 顺路重排：同运营端（已打卡的不动，其余连成最短的线再按名额切天，手动加的留在原来那天）
  app.post("/api/sales/plan/route", async (req) => tx(db, async (t) => {
    const { week } = z.object({ week: WEEK }).passthrough().parse(req.body ?? {});
    const { a, sp, w, p } = await myPlan(t, req, week);
    await routePlan(t, sp.id, w, p);
    await audit(t, a, { table: "plan", rowId: p.id, action: "update", after: { routeSorted: true }, note: "销售顺路重排" });
    return { ok: true };
  }));

  // ───── 照片上传许可
  app.post("/api/sales/uploads", async (req) => {
    const { a, c } = await mine(db, req);
    const b = z.discriminatedUnion("purpose", [
      z.object({ purpose: z.literal("checkin"), store: z.string() }),
      z.object({ purpose: z.literal("store_report"), reportClientId: z.uuid() }),
    ]).and(z.object({ kind: z.literal("photo"), contentType: z.enum(Object.keys(PHOTO_EXT) as (keyof typeof PHOTO_EXT)[]).default("image/jpeg") })).parse(req.body);
    if (b.purpose === "store_report") return issuePhotoUpload(db, a, c, { purpose: b.purpose, reportClientId: b.reportClientId }, b.contentType);
    const [s] = await db.select().from(store).where(eq(store.code, b.store));
    if (!s || await hiddenFrom(db, a, s)) throw notFound("没有这家店");
    if (!(await canCheckinHere(db, a, s))) throw deny("只能给自己片区或自己计划里的门店打卡");
    return issuePhotoUpload(db, a, c, { purpose: "checkin", storeId: s.id }, b.contentType);
  });

  // ───── 到店打卡：幂等（client_id）；后端判复核标记；同店同日合并；冷却；计划卡回写
  app.post("/api/sales/checkins", async (req) => {
    const { a, sp, c } = await mine(db, req);
    const b = visitSchema.extend({
      clientId: z.uuid(), store: z.string(), deviceTime: z.coerce.date(), fix: fixSchema, photos: z.array(photoSchema).min(1, "门头照必拍").max(4),
      clockSkewMs: z.number().int().nullable().optional(),
    }).parse(req.body);
    const rules = await salesRules(db);
    return tx(db, async (t) => {
      await lockClientId(t, "checkin", b.clientId);
      const [dup] = await t.select({ k: checkin, s: store }).from(checkin).innerJoin(store, eq(store.id, checkin.storeId))
        .where(eq(checkin.clientId, b.clientId));
      if (dup) {
        if (dup.k.userId !== a.userId || dup.k.salespersonId !== sp.id || dup.s.cityId !== c.id || dup.s.code !== b.store || await hiddenFrom(t, a, dup.s))
          throw new HttpError(409, "conflict", "这条打卡编号已被占用");
        const card = await cardFor(t, sp.id, dup.k.storeId, dup.k.deviceTime);
        return { ...(await summary(t, dup.k, rules, card?.lane ?? null)), duplicate: true };
      }
      const [s] = await t.select().from(store).where(eq(store.code, b.store)).for("no key update");
      if (!s || s.cityId !== c.id || (await hiddenFrom(t, a, s))) throw notFound("没有这家店");
      if (!(await canCheckinHere(t, a, s, b.deviceTime))) throw deny("只能给自己片区或自己计划里的门店打卡");
      const now = new Date();
      if (now.getTime() - b.deviceTime.getTime() > BACKFILL_DAYS * DAY) throw new HttpError(400, "bad_request", `打卡时间已超过 ${BACKFILL_DAYS} 天，无法补传`);
      const clockSkewMs = b.clockSkewMs == null ? null : Math.min(CLOCK_SKEW_MAX_MS, Math.max(-CLOCK_SKEW_MAX_MS, b.clockSkewMs));
      const card = await cardFor(t, sp.id, s.id, b.deviceTime);
      const v = checkVisit(b, await coopOf(t, s), card?.lane ?? null);
      const [prev] = await t.select({ t: checkin.deviceTime, lng: checkin.lng, lat: checkin.lat, slng: store.lng, slat: store.lat }).from(checkin)
        .innerJoin(store, eq(store.id, checkin.storeId))
        .where(and(eq(checkin.salespersonId, sp.id), lt(checkin.deviceTime, b.deviceTime))).orderBy(desc(checkin.deviceTime)).limit(1);
      const { flags, distanceM } = reviewFlags({
        fix: b.fix, store: { lng: s.lng, lat: s.lat }, deviceTime: b.deviceTime, serverTime: now, rules,
        prev: prev ? { at: prev.t, pt: prev.lng != null && prev.lat != null ? { lng: prev.lng, lat: prev.lat } : { lng: prev.slng, lat: prev.slat } } : null,
        photos: b.photos.map((p) => ({ takenAt: p.takenAt })),
      });
      const date = ymd(b.deviceTime);
      const uploads = await consumePhotos(t, a, c.id, { purpose: "checkin", storeId: s.id }, b.photos.map((p) => p.id));
      const [k] = await t.insert(checkin).values({
        code: await nextCode(t, "checkin", c.code), clientId: b.clientId, storeId: s.id, salespersonId: sp.id, userId: a.userId,
        deviceTime: b.deviceTime, serverTime: now,
        lng: b.fix?.lng ?? null, lat: b.fix?.lat ?? null, rawLng: b.fix?.rawLng ?? null, rawLat: b.fix?.rawLat ?? null, rawCrs: b.fix?.rawCrs ?? null,
        accuracyM: b.fix?.accuracy ?? null, distanceM, inPlan: !!card, planItemId: card?.id ?? null,
        reviewFlags: flags, reviewStatus: flags.length ? "待复核" : "无需",
        result: b.result, gapReason: v.gapReason, promisedDate: v.promisedDate, note: v.note, answers: v.answers, clockSkewMs,
      }).returning();
      for (const p of b.photos) {
        const u = uploads.get(p.id)!;
        await t.insert(photo).values({ checkinId: k!.id, objectKey: u.key, takenAt: p.takenAt ?? b.deviceTime, takenAtKnown: !!p.takenAt, source: p.source, sizeBytes: u.size, expiresOn: EXPIRES });
      }
      // 计划卡：本周的跟着这次打卡走；有疑点的先按有效算，标“已打卡·待复核”
      if (card && card.monday === ymd(mondayAt(now))) {
        const to = flags.length ? (card.status === "已打卡" ? null : "已打卡·待复核") : "已打卡";
        if (to && to !== card.status && (card.status === "待拜访" || card.status === "已打卡·待复核")) await t.update(planItem).set({ status: to }).where(eq(planItem.id, card.id));
      }
      await rebaseDay(t, s.id, sp.id, date, rules, now);
      if (b.result === "closed") await closeStore(t, a, s, now, k!.id);
      // 先录后打卡的录音挂到这次拜访
      await t.update(recording).set({ checkinId: k!.id }).where(and(eq(recording.storeId, s.id), eq(recording.salespersonId, sp.id), eq(recording.visitDate, date), isNull(recording.checkinId)));
      await audit(t, a, { table: "checkin", rowId: k!.id, action: "insert", after: { code: k!.code, store: s.code, flags, result: b.result } });
      return summary(t, k!, rules, card?.lane ?? null);
    });
  });

  // ───── 当天改结果、备注、清单：不能改时间、位置、照片；每改一项记一条 checkin_edit
  app.post("/api/sales/checkins/:code/edit", async (req) => {
    const { a, sp } = await mine(db, req);
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const b = visitSchema.extend({ clientId: z.uuid().optional() }).parse(req.body);
    const rules = await salesRules(db);
    return tx(db, async (t) => {
      const [row] = await t.select({ s: store }).from(checkin).innerJoin(store, eq(store.id, checkin.storeId))
        .where(eq(checkin.code, code)).for("no key update", { of: store });
      const [k] = await t.select().from(checkin).where(eq(checkin.code, code)).for("update");
      if (!k || k.salespersonId !== sp.id || k.userId !== a.userId) throw notFound("没有这条打卡");
      if (!canEditCheckin(a, k)) throw deny("只能改今天的打卡");
      if (k.reviewStatus === "驳回") throw new HttpError(409, "conflict", "已驳回的打卡不能再改");
      if (!row || await hiddenFrom(t, a, row.s)) throw notFound("没有这条打卡");
      const { s } = row;
      if (s.districtId != null) await t.select({ id: district.id }).from(district).where(eq(district.id, s.districtId)).for("update");
      const now = new Date();
      const [owner] = s.districtId == null ? [] : await t.select({ id: districtOwner.salespersonId }).from(districtOwner)
        .where(and(eq(districtOwner.districtId, s.districtId), openAt(districtOwner.validFrom, districtOwner.validTo, now)));
      const owns = owner?.id === sp.id;
      const preserved = Object.fromEntries(["contact_name", "contact"].filter((f) => Object.hasOwn(k.answers, f)).map((f) => [f, k.answers[f]]));
      const card = await cardFor(t, sp.id, k.storeId, k.deviceTime);
      const v = checkVisit({ ...b, answers: owns && !k.contactPurgedAt ? b.answers : { ...historicalAnswers(b.answers), ...preserved } },
        await coopOf(t, s), card?.lane ?? null, !owns || !!k.contactPurgedAt);
      const next = { result: b.result, gapReason: v.gapReason, promisedDate: v.promisedDate, note: v.note, answers: v.answers };
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter((f) => JSON.stringify(next[f] ?? null) !== JSON.stringify(k[f] ?? null));
      for (const f of changed) await t.insert(checkinEdit).values({ checkinId: k.id, field: f, oldValue: k[f] ?? null, newValue: next[f] ?? null, byUserId: a.userId, at: now });
      if (!changed.length) return { ok: true, changed };
      await t.update(checkin).set(next).where(eq(checkin.id, k.id));
      if (owns && changed.includes("result")) {
        await t.update(cooldown).set({ revokedAt: now }).where(and(eq(cooldown.sourceCheckinId, k.id), isNull(cooldown.revokedAt)));
        await rebaseDay(t, k.storeId, sp.id, ymd(k.deviceTime), rules, now);
        if (b.result === "closed") await closeStore(t, a, s, now, k.id);
      }
      await audit(t, a, { table: "checkin", rowId: k.id, action: "update", before: Object.fromEntries(changed.map((f) => [f, k[f]])), after: Object.fromEntries(changed.map((f) => [f, next[f]])), note: "销售当天修改" });
      return { ok: true, changed };
    });
  });

  // ───── 我的记录：周报、每天的日记录（过了 24 点读冻结的那份）、当周的打卡
  app.get("/api/sales/records", async (req) => {
    const { a, sp, c } = await mine(db, req);
    const q = z.object({ week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.query);
    const now = new Date(), cur = mondayAt(now);
    const monday = q.week ? dayStart(q.week) : cur;
    if (isoWeekday(monday) !== 1) throw new HttpError(400, "bad_request", "week 要给周一的日期");
    if (monday > cur) throw new HttpError(400, "bad_request", "这一周还没开始");
    if (monday.getTime() === cur.getTime()) await tx(db, (t) => ensurePlan(t, c.id, sp.id, ymd(monday), now));
    const { wd, dates, today } = await loadWeek(db, c.id, monday, now);
    const frozen = await freezeDays(db, wd, [sp.id], dates, today, now);
    const names = new Map((await idsToNames(db, [...wd.checks.map((x) => x.storeId), ...wd.items.map((x) => x.storeId)])).map((s) => [s.id, s.name]));
    const make = () => {
      const w = wd.weekStat([sp.id]);
      return { ...w, must: w.must.map((m) => ({ store: m.store, salesperson: sp.name })), follows: w.follows.map((f) => ({ store: names.get(f.storeId) ?? "（门店已不在库）", date: f.date })) };
    };
    const report = today >= 7 ? await frozenWeek(db, c.id, dates[0]!, "个人", sp.id, make) : make();
    const notes = await db.select().from(dayLog).where(and(eq(dayLog.salespersonId, sp.id), inArray(dayLog.date, dates)));

    const end = new Date(monday.getTime() + 7 * DAY);
    const candidates = await db.select({ k: checkin, s: store, dn: district.name }).from(checkin)
      .innerJoin(store, eq(store.id, checkin.storeId)).leftJoin(district, eq(district.id, store.districtId))
      .where(and(eq(checkin.salespersonId, sp.id), eq(store.cityId, c.id), gte(checkin.deviceTime, monday), lt(checkin.deviceTime, end))).orderBy(desc(checkin.deviceTime));
    const ks = [], cutoffs = new Map<number | null, Date | null>();
    for (const row of candidates) {
      const { k, s } = row;
      if (await hiddenFrom(db, a, s)) continue;
      if (!cutoffs.has(s.districtId)) cutoffs.set(s.districtId, await visitCutoff(db, a, s, now));
      if (canViewCheckin(a, s, k, cutoffs.get(s.districtId), now)) ks.push(row);
    }
    const ids = ks.map((x) => x.k.id).concat(-1);
    const ps = await db.select({ id: photo.id, checkinId: photo.checkinId, takenAt: photo.takenAt, known: photo.takenAtKnown, source: photo.source, deletedAt: photo.deletedAt, expiresOn: photo.expiresOn }).from(photo).where(inArray(photo.checkinId, ids));
    const rs = await db.select().from(recording).where(and(eq(recording.salespersonId, sp.id), gte(recording.visitDate, dates[0]!), lt(recording.visitDate, ymd(end))));
    const rules = await salesRules(db);
    const codeOf = new Map(ks.map((x) => [x.k.id, x.k.code]));
    const checks = ks.map(({ k, s, dn }) => {
      const date = ymd(k.deviceTime), review = reviewStatusAt(k, rules.autoDays, now);
      const recs = rs.filter((r) => r.storeId === s.id && (r.checkinId === k.id || (r.checkinId == null && r.visitDate === date))
        && canViewCheckin(a, s, { salespersonId: r.salespersonId, deviceTime: r.startedAt }, cutoffs.get(s.districtId), now));
      return {
        code: k.code, date, time: k.deviceTime, serverTime: k.serverTime, store: { code: s.code, name: s.name, district: dn }, inPlan: k.inPlan, review, flags: k.reviewFlags,
        rejectReason: review === "驳回" ? k.rejectReason : null, mergedInto: k.mergedIntoId ? codeOf.get(k.mergedIntoId) ?? null : null,
        distanceM: k.lat != null ? k.distanceM : null, accuracyM: k.accuracyM, result: k.result, gapReason: k.gapReason, promisedDate: k.promisedDate,
        note: k.note, answers: canViewContact(a, s) ? k.answers : historicalAnswers(k.answers), canEdit: review !== "驳回" && ymd(k.serverTime) === ymd(now),
        photos: ps.filter((p) => p.checkinId === k.id).map((p) => ({ id: p.id, takenAt: p.known ? p.takenAt : null, source: p.source, expired: !!p.deletedAt || p.expiresOn <= ymd(now) })),
        recordings: recs.map((r) => ({ clientId: r.clientId, startedAt: r.startedAt, durationS: r.durationS, status: r.status, interrupted: r.interrupted, expired: !!r.deletedAt || r.expiresOn <= ymd(now) })),
      };
    });
    return {
      week: { monday: dates[0], dates, today, current: today >= 0 && today < 7, frozen: today >= 7, prev: ymd(new Date(monday.getTime() - 7 * DAY)) },
      report,
      days: [0, 1, 2, 3, 4, 5, 6].filter((d) => d <= today).reverse().map((d) => ({
        d, date: dates[d]!, note: notes.find((n) => n.date === dates[d])?.note ?? null, today: d === today,
        log: d < today ? frozen.get(`${sp.id}|${dates[d]}`) ?? { ...wd.dayStat(sp.id, d), quota: wd.quotaOf(sp.id)[d] ?? 0 } : { ...wd.dayStat(sp.id, d), quota: wd.quotaOf(sp.id)[d] ?? 0 },
      })),
      checks,
    };
  });

  // 当日备注（选填）：只能写今天的
  app.post("/api/sales/day-note", async (req) => {
    const { sp } = await mine(db, req);
    const { note } = z.object({ note: z.string().max(200) }).parse(req.body);
    const date = ymd(new Date()), v = note.trim() || null;
    await db.insert(dayLog).values({ salespersonId: sp.id, date, note: v }).onConflictDoUpdate({ target: [dayLog.salespersonId, dayLog.date], set: { note: v } });
    return { ok: true, date };
  });

  // ───── 跑店录音：开一段 → 每 10 秒交一块 → 收尾（拼接、转码、进存储）
  async function assertRecordingDistrict(t: Db, districtId: number | null, spId: number, startedAt: Date, creating = false) {
    if (districtId === null) throw deny("只能在自己片区的门店录音");
    // 与片区交接共用区县行锁，授权时段在录音写入完成前保持稳定。
    await t.select({ id: district.id }).from(district).where(eq(district.id, districtId)).for("share");
    const [owner] = await t.select({ id: districtOwner.id }).from(districtOwner).where(and(
      eq(districtOwner.districtId, districtId), eq(districtOwner.salespersonId, spId),
      openAt(districtOwner.validFrom, districtOwner.validTo, startedAt),
      creating ? openAt(districtOwner.validFrom, districtOwner.validTo) : undefined,
    )).limit(1);
    if (!owner) throw deny("只能在自己片区的门店录音");
  }

  app.post("/api/sales/recordings", async (req) => {
    const { a, sp, c } = await mine(db, req);
    const b = z.object({ clientId: z.uuid(), store: z.string(), startedAt: z.coerce.date(), mime: z.string().max(80) }).parse(req.body);
    return tx(db, async (t) => {
      await lockClientId(t, "recording_user", String(a.userId));
      await lockClientId(t, "recording", b.clientId);
      const [s] = await t.select().from(store).where(eq(store.code, b.store));
      if (!s || s.cityId !== c.id || await hiddenFrom(t, a, s)) throw notFound("没有这家店");
      const [dup] = await t.select().from(recording).where(eq(recording.clientId, b.clientId));
      if (dup) {
        if (dup.salespersonId !== sp.id || dup.storeId !== s.id) throw new HttpError(409, "conflict", "录音编号已被占用");
        return { ok: true, status: dup.status };
      }
      if (!(await canCheckinHere(t, a, s))) throw deny("只能在自己片区或自己计划里的门店录音");
      const cutoff = new Date(Date.now() - RECORDING_IDLE_MS);
      const profiles = t.select({ id: userRole.salespersonId }).from(userRole).where(eq(userRole.userId, a.userId));
      const [active] = await t.select({ n: sql<number>`count(*)::int` }).from(recording).where(and(
        inArray(recording.salespersonId, profiles), inArray(recording.status, RECORDING_ACTIVE), gte(recording.createdAt, cutoff)));
      if (active!.n >= RECORDING_ACTIVE_PER_USER) throw new HttpError(409, "conflict", "同时进行的录音过多，请先完成前一段录音");
      const earliest = new Date(Date.now() - (await getSetting(t, "media_retention_days")).value * DAY);
      if (ymd(b.startedAt) <= ymd(earliest)) throw new HttpError(410, "expired", "录音上传已过期");
      if (b.startedAt.getTime() > Date.now() + FUTURE_TOLERANCE_MS) throw new HttpError(400, "bad_request", "录音时间在未来，请校准手机时间");
      await assertRecordingDistrict(t, s.districtId, sp.id, b.startedAt, true);
      const date = ymd(b.startedAt);
      const [head] = await t.select({ id: checkin.id }).from(checkin).where(and(eq(checkin.storeId, s.id), eq(checkin.salespersonId, sp.id), isNull(checkin.mergedIntoId),
        ne(checkin.reviewStatus, "驳回"), gte(checkin.deviceTime, dayStart(date)), lt(checkin.deviceTime, new Date(dayStart(date).getTime() + DAY))));
      await t.insert(recording).values({ clientId: b.clientId, storeId: s.id, salespersonId: sp.id, checkinId: head?.id ?? null, visitDate: date, startedAt: b.startedAt,
        format: b.mime, status: "录制中", expiresOn: EXPIRES });
      return { ok: true, status: "录制中" };
    });
  });

  async function lockedRecording(t: Db, clientId: string, a: Actor, cityId: number) {
    const [row] = await t.select({ r: recording, s: store }).from(recording).innerJoin(store, eq(store.id, recording.storeId))
      .where(eq(recording.clientId, clientId)).for("update", { of: recording });
    if (!row || row.r.salespersonId !== a.salespersonId || row.s.cityId !== cityId || await hiddenFrom(t, a, row.s))
      throw notFound("没有这段录音");
    if (row.r.deletedAt || row.r.expiresOn <= ymd(new Date()) ||
        (RECORDING_ACTIVE.includes(row.r.status) && row.r.createdAt < new Date(Date.now() - RECORDING_IDLE_MS)))
      throw new HttpError(410, "expired", "录音上传已过期");
    await assertRecordingDistrict(t, row.s.districtId, row.r.salespersonId, row.r.startedAt);
    return row;
  }

  app.put("/api/sales/recordings/:clientId/chunks/:seq", { bodyLimit: RECORDING_CHUNK_BYTES }, async (req) => {
    const p = z.object({ clientId: z.uuid(), seq: z.coerce.number().int().min(0).max(RECORDING_CHUNKS - 1) }).parse(req.params);
    const { a, c } = await mine(db, req);
    const body = req.body;
    if (!Buffer.isBuffer(body) || !body.length) throw new HttpError(400, "bad_request", "录音块是空的");
    if (body.length > RECORDING_CHUNK_BYTES) throw new HttpError(413, "too_large", "录音块超过大小上限");
    return tx(db, async (t) => {
      const { r } = await lockedRecording(t, p.clientId, a, c.id);
      if (!RECORDING_ACTIVE.includes(r.status)) return { ok: true, status: r.status };
      await lockClientId(t, "recording_spool", "quota");
      await saveChunk(p.clientId, p.seq, body);
      if (p.seq + 1 > r.segCount) await t.update(recording).set({ segCount: p.seq + 1 }).where(eq(recording.id, r.id));
      return { ok: true };
    });
  });

  app.post("/api/sales/recordings/:clientId/close", async (req) => {
    const p = z.object({ clientId: z.uuid() }).parse(req.params);
    const b = z.object({ chunks: z.number().int().min(0).max(RECORDING_CHUNKS), durationS: z.number().int().min(0).max(RECORDING_SECONDS + 10),
      reason: z.enum(["user", "max", "hidden", "interrupted", "error"]) }).parse(req.body);
    const { a, c } = await mine(db, req);
    const result = await tx(db, async (t) => {
      const { r, s } = await lockedRecording(t, p.clientId, a, c.id);
      if (!RECORDING_ACTIVE.includes(r.status)) return { ok: true, status: r.status, durationS: r.durationS };
      const interrupted = b.reason !== "user" && b.reason !== "max";
      if (!b.chunks) {
        await t.update(recording).set({ status: "失败", durationS: 0, interrupted, segCount: 0 }).where(eq(recording.id, r.id));
        return { ok: true, status: "失败", durationS: 0 };
      }
      const miss = missingChunks(await chunksOf(p.clientId), b.chunks);
      if (miss.length) throw new HttpError(409, "chunks_missing", `还差 ${miss.length} 块没收到`);
      try {
        const out = await assemble(p.clientId, b.chunks, r.format ?? "");
        const key = `audio/${mediaEnvironment()}/${s.code}/${r.visitDate.slice(0, 7)}/${p.clientId}.${out.ext}`;
        await mediaStore().putFile(key, out.file, out.size, out.mime);
        const durationS = out.durationS ?? b.durationS;
        await t.update(recording).set({ status: "已上传", objectKey: key, sizeBytes: out.size, durationS, interrupted, segCount: b.chunks,
          format: out.transcoded ? "m4a" : r.format }).where(eq(recording.id, r.id));
        return { ok: true, status: "已上传", durationS, transcoded: out.transcoded };
      } finally {
        await dropAssembly(p.clientId);
      }
    });
    await dropChunks(p.clientId);
    return result;
  });

  // ───── 上报新店：店名、业态、当前定位、门头照；附近相近的店先提示；上报后马上能打卡（计划外）
  app.get("/api/sales/nearby", async (req) => {
    const { a, c } = await mine(db, req);
    const q = z.object({ lng: z.coerce.number(), lat: z.coerce.number(), name: z.string().max(60).default("") }).parse(req.query);
    const ds = await db.select({ id: district.id, name: district.name, boundary: district.boundary }).from(district).where(eq(district.cityId, c.id));
    const d = ds.find((x) => inBoundary([q.lng, q.lat], x.boundary));
    const box = 0.002; // 约 200 米的方框里再按直线距离筛
    const near = await db.select({ s: store }).from(store).where(and(eq(store.cityId, c.id), notInArray(store.status, ["下线", "驳回"]),
      sql`${store.lng} between ${q.lng - box} and ${q.lng + box}`, sql`${store.lat} between ${q.lat - box} and ${q.lat + box}`));
    const name = q.name.trim();
    const visible = [];
    for (const r of near) if (!(await hiddenFrom(db, a, r.s))) visible.push(r);
    const similar = visible.filter(({ s }) => meters([s.lng, s.lat], [q.lng, q.lat]) <= SIMILAR_STORE_M && (!name || similarName(s.name, name)))
      .map(({ s }) => ({ code: s.code, name: s.name, distanceM: Math.round(meters([s.lng, s.lat], [q.lng, q.lat])) })).slice(0, 5);
    return { district: d ? { name: d.name, mine: a.ownDistrictIds.includes(d.id) } : null, similar };
  });

  // 我上报的新店和处理结果
  app.get("/api/sales/store-reports", async (req) => {
    const { sp } = await mine(db, req);
    const rows = await db.select({ r: storeReport, name: store.name, dn: district.name }).from(storeReport).innerJoin(store, eq(store.id, storeReport.storeId))
      .leftJoin(district, eq(district.id, store.districtId)).where(eq(storeReport.reporterSpId, sp.id)).orderBy(desc(storeReport.reportedAt)).limit(100);
    return { rows: rows.map(({ r, name, dn }) => ({ code: r.code, name, district: dn, reportedAt: r.reportedAt, result: r.result ?? "待审核", reviewedAt: r.reviewedAt,
      reason: r.result === "驳回" && r.note && !r.note.startsWith("当前定位") ? r.note : null })) };
  });

  app.post("/api/sales/store-reports", async (req) => {
    const { a, sp, c } = await mine(db, req);
    const b = z.object({
      clientId: z.uuid(), name: z.string().trim().min(1).max(60), bizType: z.enum(["coffee", "tea", "bakery", "other"]),
      fix: fixSchema.unwrap(), photo: photoSchema, deviceTime: z.coerce.date(),
    }).parse(req.body);
    if (!canReportStore(a, c.id)) throw deny("只有销售能上报新店");
    return tx(db, async (t) => {
      await lockClientId(t, "store_report", b.clientId);
      const [dup] = await t.select({ r: storeReport, s: store }).from(storeReport).innerJoin(store, eq(store.id, storeReport.storeId)).where(eq(storeReport.clientId, b.clientId));
      if (dup) {
        if (dup.r.reporterUserId !== a.userId || dup.r.reporterRoleId !== a.roleId || dup.r.reporterSpId !== sp.id || dup.s.cityId !== c.id)
          throw new HttpError(409, "conflict", "这条上报编号已被占用");
        return { store: dup.s.code, report: dup.r.code, duplicate: true };
      }
      const ds = await t.select({ id: district.id, name: district.name, boundary: district.boundary }).from(district).where(eq(district.cityId, c.id));
      const d = ds.find((x) => inBoundary([b.fix.lng, b.fix.lat], x.boundary));
      if (!d) throw new HttpError(400, "bad_request", `这个位置不在${c.name}的区县里，不能上报`);

      const month = ymd(b.deviceTime).slice(0, 7);
      const uploads = await consumePhotos(t, a, c.id, { purpose: "store_report", reportClientId: b.clientId }, [b.photo.id]);
      const u = uploads.get(b.photo.id)!;
      const [s] = await t.insert(store).values({
        code: await nextCode(t, "store", c.code), cityId: c.id, districtId: d.id, name: b.name, bizType: b.bizType === "other" ? null : b.bizType,
        lng: Math.round(b.fix.lng * 1e6) / 1e6, lat: Math.round(b.fix.lat * 1e6) / 1e6, source: "sales_report", status: "待审核",
        firstSeenMonth: month, lastSeenMonth: month, createdBy: a.userId,
      }).returning();
      const reportedAt = new Date();
      const notes = b.fix.accuracy != null ? [`当前定位 ±${Math.round(b.fix.accuracy)} m`] : [];
      if (abnormalPhotoTime(b.photo.takenAt, b.deviceTime, reportedAt)) notes.push("拍摄时间异常");
      const [rep] = await t.insert(storeReport).values({ code: await nextCode(t, "store_report", c.code), storeId: s!.id, reporterSpId: sp.id, reporterUserId: a.userId, reporterRoleId: a.roleId, reportedAt, clientId: b.clientId,
        note: notes.join(" · ") || null }).returning();
      await t.insert(photo).values({ storeReportId: rep!.id, objectKey: u.key, takenAt: b.photo.takenAt ?? b.deviceTime, takenAtKnown: !!b.photo.takenAt, source: b.photo.source, sizeBytes: u.size, expiresOn: EXPIRES });
      await audit(t, a, { table: "store_report", rowId: rep!.id, action: "insert", after: { store: s!.code, name: b.name, district: d.name } });
      return { store: s!.code, report: rep!.code, district: d.name, mine: a.ownDistrictIds.includes(d.id) };
    });
  });
};
