import { maskStorePhone } from "../domain/store-phone.ts";
import { and, desc, eq, gte, inArray, isNull, lt, ne, notInArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { openAt } from "../access/actor.ts";
import { canDoOps } from "../access/policy.ts";
import { actorOf, deny, HttpError } from "../app.ts";
import type { Db } from "../db/client.ts";
import { checkin, dayLog, district, districtOwner, photo, plan, planItem, quota, recording, salesperson, store, storeMonth, storeTagMonth, weekReport } from "../db/schema/index.ts";
import { ensurePlan } from "../domain/plan.ts";
import { type RCheck, type RItem, type RRec, valid, WeekData } from "../domain/report.ts";
import { reviewStatusAt } from "../domain/review.ts";
import { getSetting } from "../domain/settings.ts";
import { isoWeekday, mondayAt, ymd } from "../domain/week.ts";
import { ACTIVE_COOP, tagMonth } from "./areas.ts";
import { cityByCode } from "./geo.ts";

const DAY = 86400_000;
const DEAD_ITEM = ["跳过", "失效"]; // 不算进安排的卡

/** 取一城一周的数据交给 WeekData 算。过去的日子和往周读冻结的那份（见 freezeDays、frozenWeek） */
export async function loadWeek(db: Db, cityId: number, monday: Date, now: Date) {
  const end = new Date(monday.getTime() + 7 * DAY), cur = mondayAt(now);
  const today = monday.getTime() === cur.getTime() ? isoWeekday(now) - 1 : monday < cur ? 7 : -1;
  const dates = [0, 1, 2, 3, 4, 5, 6].map((d) => ymd(new Date(monday.getTime() + d * DAY)));
  const { value: autoDays } = await getSetting(db, "review_auto_days");
  const { value: defQuota } = await getSetting<number[]>(db, "day_quota");

  const sps = await db.select().from(salesperson).where(eq(salesperson.cityId, cityId)).orderBy(salesperson.code);
  const spIds = sps.map((s) => s.id).concat(-1);
  const items = await db.select({ it: planItem, spId: plan.salespersonId, storeName: store.name }).from(planItem)
    .innerJoin(plan, eq(plan.id, planItem.planId)).innerJoin(store, eq(store.id, planItem.storeId))
    .where(and(inArray(plan.salespersonId, spIds), eq(plan.weekMonday, dates[0]!), eq(plan.status, "已发布"), notInArray(planItem.status, DEAD_ITEM)));
  const quotas = await db.select().from(quota).where(and(inArray(quota.salespersonId, spIds), eq(quota.weekMonday, dates[0]!)));
  const cs = await db.select({ c: checkin, lng: store.lng, lat: store.lat }).from(checkin).innerJoin(store, eq(store.id, checkin.storeId))
    .where(and(eq(store.cityId, cityId), gte(checkin.deviceTime, monday), lt(checkin.deviceTime, end)));
  const recs = await db.select({ r: recording }).from(recording).innerJoin(store, eq(store.id, recording.storeId))
    .where(and(eq(store.cityId, cityId), gte(recording.visitDate, dates[0]!), lt(recording.startedAt, new Date(end.getTime() + DAY)), ne(recording.status, "失败")));

  const checks: RCheck[] = cs.map(({ c, lng, lat }) => ({
    id: c.id, code: c.code, spId: c.salespersonId, storeId: c.storeId, time: c.deviceTime, date: ymd(c.deviceTime),
    day: Math.floor((c.deviceTime.getTime() - monday.getTime()) / DAY), review: reviewStatusAt(c, autoDays, now), flags: c.reviewFlags,
    inPlan: c.inPlan, planItemId: c.planItemId, lng: c.lng, lat: c.lat, storeLng: lng, storeLat: lat,
    distanceM: c.distanceM, accuracyM: c.accuracyM, note: c.note,
    result: c.result, gapReason: c.gapReason, promisedDate: c.promisedDate, answers: c.answers ?? {},
  }));
  const rItems: RItem[] = items.map(({ it, spId, storeName }) => ({
    id: it.id, spId, storeId: it.storeId, storeName, lane: it.lane, reason: it.reason, source: it.source, salesEdit: it.salesEdit, day: (it.weekday ?? 1) - 1,
  }));
  const rRecs: RRec[] = recs.filter(({ r }) => dates.includes(r.visitDate)).map(({ r }) => ({
    spId: r.salespersonId, storeId: r.storeId, date: r.visitDate, checkinId: r.checkinId, seconds: r.durationS ?? 0,
  }));
  const q = new Map(sps.map((s) => {
    const row = quotas.find((x) => x.salespersonId === s.id);
    return [s.id, row ? [row.d1, row.d2, row.d3, row.d4, row.d5, row.d6, row.d7] : [...defQuota]];
  }));

  // 门店档案里的现用牛奶：本周到过的店，取到本周末为止最近一次填过的
  const seen = [...new Set(checks.filter(valid).map((c) => c.storeId))];
  const hist = seen.length ? await db.select({ storeId: checkin.storeId, answers: checkin.answers, review: checkin.reviewStatus })
    .from(checkin).where(and(inArray(checkin.storeId, seen), lt(checkin.deviceTime, end))).orderBy(desc(checkin.deviceTime)) : [];
  const milk = new Map<number, unknown>();
  for (const h of hist) if (!milk.has(h.storeId) && h.review !== "驳回" && h.answers?.milk != null && String(h.answers.milk).trim()) milk.set(h.storeId, h.answers.milk);

  const wd = new WeekData(today, checks, rItems, rRecs, q, milk).withDates(dates);
  return { wd, dates, today, sps };
}

/** 本周和往周都按周一日期认；不能看还没开始的周 */
function parseMonday(s: string | undefined, now: Date) {
  const cur = mondayAt(now);
  if (!s) return cur;
  const t = new Date(`${s}T00:00:00+08:00`);
  if (Number.isNaN(t.getTime()) || isoWeekday(t) !== 1) throw new HttpError(400, "bad_request", "week 要给周一的日期");
  if (t > cur) throw new HttpError(400, "bad_request", "这一周还没开始");
  return t;
}

/**
 * 日报周报：右上角切“全员 / 某位销售”。顶部统计卡和“每人每天”两个板块共用；
 * 全员板块另有本周整体周报和往周整体周报，个人板块另有逐天的日记录（展开到门店）和个人周报。
 */
export const reportRoutes = (db: Db) => async (app: FastifyInstance) => {
  app.get("/api/ops/report", async (req) => {
    const q = z.object({ city: z.string(), week: z.string().optional(), sp: z.string().optional() }).parse(req.query);
    const c = await cityByCode(db, q.city);
    const a = actorOf(req);
    if (!canDoOps(a, "plan.manage", c.id)) throw deny("只有本城运营能看日报周报");
    const now = new Date(), monday = parseMonday(q.week, now);
    // 懒判断：看本周前先把每个人的计划补做到位（发布、结算上周、生成）
    if (monday.getTime() === mondayAt(now).getTime()) {
      const ids = await db.selectDistinct({ id: districtOwner.salespersonId }).from(districtOwner).innerJoin(district, eq(district.id, districtOwner.districtId))
        .where(and(eq(district.cityId, c.id), openAt(districtOwner.validFrom, districtOwner.validTo, now)));
      for (const { id } of ids) await db.transaction((t) => ensurePlan(t as unknown as Db, c.id, id, ymd(monday), now));
    }
    const { wd, dates, today, sps } = await loadWeek(db, c.id, monday, now);

    const owners = await db.select({ spId: districtOwner.salespersonId, name: district.name }).from(districtOwner)
      .innerJoin(district, eq(district.id, districtOwner.districtId))
      .where(and(eq(district.cityId, c.id), openAt(districtOwner.validFrom, districtOwner.validTo, now))).orderBy(district.code);
    const areasOf = (id: number) => owners.filter((o) => o.spId === id).map((o) => o.name);
    // 有片区的、或这周有卡有打卡的才列出来
    const people = sps.filter((s) => areasOf(s.id).length || wd.items.some((it) => it.spId === s.id) || wd.checks.some((x) => x.spId === s.id));
    const one = q.sp ? people.find((s) => s.code === q.sp) ?? sps.find((s) => s.code === q.sp) : null;
    if (q.sp && !one) throw new HttpError(404, "not_found", "没有这位销售");
    const scope = one ? [one] : people;
    const spName = new Map(sps.map((s) => [s.id, s.name]));

    const frozen = await freezeDays(db, wd, people.map((s) => s.id), dates, today, now);
    const dayOf = (id: number, d: number) => frozen.get(`${id}|${dates[d]}`) ?? { ...wd.dayStat(id, d), quota: wd.quotaOf(id)[d] ?? 0 };
    const cell = (id: number, d: number) => d > today
      ? { d, future: true, quota: wd.quotaOf(id)[d] ?? 0, plan: wd.itemsOn(id, d).length }
      : { d, future: false, ...dayOf(id, d) };
    const storeNames = new Map((await idsToNames(db, wd.checks.map((x) => x.storeId))).map((s) => [s.id, s.name]));
    const named = (w: ReturnType<WeekData["weekStat"]>) => ({
      ...w, must: w.must.map((m) => ({ store: m.store, salesperson: spName.get(m.spId) ?? "" })),
      follows: w.follows.map((f) => ({ store: storeNames.get(f.storeId) ?? "（门店已不在库）", date: f.date })),
    });

    // 待复核：只看积压（超时自动通过的不算），按所选范围
    const { value: autoDays } = await getSetting(db, "review_auto_days");
    const pend = await db.select({ c: checkin }).from(checkin).innerJoin(store, eq(store.id, checkin.storeId))
      .where(and(eq(store.cityId, c.id), eq(checkin.reviewStatus, "待复核"), inArray(checkin.salespersonId, scope.map((s) => s.id).concat(-1))));
    const pending = pend.filter(({ c: k }) => reviewStatusAt(k, autoDays, now) === "待复核").length;

    // 往周的周报读冻结的那份：第一次读到时生成并存下
    const past = today >= 7;
    const freezeWeek = (scope: "个人" | "全员", spId: number | null, make: () => ReturnType<typeof named>) =>
      past ? frozenWeek(db, c.id, dates[0]!, scope, spId, make) : Promise.resolve(make());
    const res = {
      week: { monday: dates[0], dates, today, current: today >= 0 && today < 7, frozen: past },
      pending,
      people: await Promise.all(people.map(async (s) => ({
        code: s.code, name: s.name, color: s.color, avatarChar: s.avatarChar, areas: areasOf(s.id),
        days: [0, 1, 2, 3, 4, 5, 6].map((d) => cell(s.id, d)), week: await freezeWeek("个人", s.id, () => named(wd.weekStat([s.id]))),
      }))),
      report: one ? await freezeWeek("个人", one.id, () => named(wd.weekStat([one.id]))) : await freezeWeek("全员", null, () => named(wd.weekStat(scope.map((s) => s.id)))),
      history: [] as { monday: string; sunday: string; report: ReturnType<typeof named> }[],
      days: [] as Awaited<ReturnType<typeof dayDetail>>,
    };
    if (!one) {
      // 往周整体周报：往前 4 周，读冻结的那份；还没冻结的现算后存下
      for (let n = 1; n <= 4; n++) {
        const m = new Date(monday.getTime() - n * 7 * DAY);
        const [fz] = await db.select().from(weekReport).where(and(eq(weekReport.cityId, c.id), eq(weekReport.weekMonday, ymd(m)), eq(weekReport.scope, "全员")));
        if (fz) { res.history.push({ monday: ymd(m), sunday: ymd(new Date(m.getTime() + 6 * DAY)), report: fz.content as ReturnType<typeof named> }); continue; }
        const h = await loadWeek(db, c.id, m, now);
        const ids = h.sps.filter((s) => people.some((p) => p.id === s.id) || h.wd.items.some((it) => it.spId === s.id) || h.wd.checks.some((x) => x.spId === s.id)).map((s) => s.id);
        const hn = new Map((await idsToNames(db, h.wd.checks.map((x) => x.storeId))).map((s) => [s.id, s.name]));
        const w = h.wd.weekStat(ids);
        const rep = { ...w,
          must: w.must.map((x) => ({ store: x.store, salesperson: spName.get(x.spId) ?? "" })),
          follows: w.follows.map((f) => ({ store: hn.get(f.storeId) ?? "（门店已不在库）", date: f.date })) };
        res.history.push({ monday: h.dates[0]!, sunday: h.dates[6]!, report: await frozenWeek(db, c.id, h.dates[0]!, "全员", null, () => rep) });
      }
    } else {
      res.days = (await dayDetail(db, wd, one.id, dates, today, c.id)).map((x) => ({ ...x, log: x.d < today ? frozen.get(`${one.id}|${x.date}`) ?? x.log : x.log }));
    }
    return res;
  });
};

/**
 * 日记录到点冻结：过了那天 24 点，第一次读到时把当天的统计存进 day_log（备注不动），以后读存下的那份。
 * 返回 “spId|日期” → 冻结的统计
 */
export async function freezeDays(db: Db, wd: WeekData, spIds: number[], dates: string[], today: number, now: Date) {
  const past = [0, 1, 2, 3, 4, 5, 6].filter((d) => d < today);
  const out = new Map<string, ReturnType<WeekData["dayStat"]> & { quota: number }>();
  if (!past.length || !spIds.length) return out;
  const rows = await db.select().from(dayLog).where(and(inArray(dayLog.salespersonId, spIds), inArray(dayLog.date, past.map((d) => dates[d]!))));
  for (const id of spIds) for (const d of past) {
    const r = rows.find((x) => x.salespersonId === id && x.date === dates[d]);
    if (r?.frozenAt && r.stats) { out.set(`${id}|${dates[d]}`, r.stats as ReturnType<WeekData["dayStat"]> & { quota: number }); continue; }
    const stats = { ...wd.dayStat(id, d), quota: wd.quotaOf(id)[d] ?? 0 };
    await db.insert(dayLog).values({ salespersonId: id, date: dates[d]!, stats, frozenAt: now })
      .onConflictDoUpdate({ target: [dayLog.salespersonId, dayLog.date], set: { stats, frozenAt: now }, setWhere: sql`${dayLog.frozenAt} is null` });
    out.set(`${id}|${dates[d]}`, stats);
  }
  return out;
}

/** 往周周报冻结：有就读，没有就算好存下。并发时以先存的为准 */
export async function frozenWeek<T>(db: Db, cityId: number, monday: string, scope: "个人" | "全员", spId: number | null, make: () => T): Promise<T> {
  const where = and(eq(weekReport.cityId, cityId), eq(weekReport.weekMonday, monday), eq(weekReport.scope, scope),
    spId == null ? isNull(weekReport.salespersonId) : eq(weekReport.salespersonId, spId));
  const [r] = await db.select().from(weekReport).where(where);
  if (r) return r.content as T;
  const content = make();
  await db.insert(weekReport).values({ cityId, weekMonday: monday, scope, salespersonId: spId, content: content as object }).onConflictDoNothing();
  const [w] = await db.select().from(weekReport).where(where);
  return (w?.content ?? content) as T;
}

export async function idsToNames(db: Db, ids: number[]) {
  const u = [...new Set(ids)];
  return u.length ? db.select({ id: store.id, name: store.name }).from(store).where(inArray(store.id, u)) : [];
}

/** 个人板块的日记录：今天往前每天一条，展开是当天的门店，每家店有门店信息和这次跑店情况 */
async function dayDetail(db: Db, wd: WeekData, spId: number, dates: string[], today: number, cityId: number) {
  const ds = [0, 1, 2, 3, 4, 5, 6].filter((d) => d <= today).reverse();
  const notes = await db.select().from(dayLog).where(and(eq(dayLog.salespersonId, spId), inArray(dayLog.date, dates)));
  const rows = ds.map((d) => {
    const cs = wd.checks.filter((c) => c.spId === spId && c.day === d).sort((a, b) => a.time.getTime() - b.time.getTime());
    const its = wd.itemsOn(spId, d);
    const list: { storeId: number; item: RItem | null }[] = its.map((it) => ({ storeId: it.storeId, item: it }));
    for (const c of cs) if (!list.some((x) => x.storeId === c.storeId)) list.push({ storeId: c.storeId, item: wd.items.find((it) => it.spId === spId && it.storeId === c.storeId) ?? null });
    return { d, list, cs };
  });
  const sids = [...new Set(rows.flatMap((r) => r.list.map((x) => x.storeId)))].concat(-1);
  const stores = await db.select({ id: store.id, code: store.code, name: store.name, address: store.address, status: store.status, district: district.name })
    .from(store).leftJoin(district, eq(district.id, store.districtId)).where(inArray(store.id, sids));
  const snaps = await db.select().from(storeMonth).where(inArray(storeMonth.storeId, sids)).orderBy(desc(storeMonth.month));
  const month = await tagMonth(db, cityId);
  const coops = month ? await db.select({ s: storeTagMonth.storeId, v: storeTagMonth.value }).from(storeTagMonth)
    .where(and(inArray(storeTagMonth.storeId, sids), eq(storeTagMonth.month, month), eq(storeTagMonth.tagKey, "coop"))) : [];
  const cids = rows.flatMap((r) => r.cs.map((c) => c.id)).concat(-1);
  const photos = await db.select({ id: photo.id, checkinId: photo.checkinId, takenAt: photo.takenAt, known: photo.takenAtKnown, deletedAt: photo.deletedAt }).from(photo).where(inArray(photo.checkinId, cids));

  return rows.map(({ d, list, cs }) => ({
    d, date: dates[d]!, note: notes.find((n) => n.date === dates[d])?.note ?? null, log: wd.dayStat(spId, d), plan: wd.itemsOn(spId, d).length,
    stores: list.map(({ storeId, item }) => {
      const s = stores.find((x) => x.id === storeId), snap = snaps.find((x) => x.storeId === storeId), cv = coops.find((x) => x.s === storeId)?.v as string | undefined;
      return {
        store: s ? { code: s.code, name: s.name, address: s.address, district: s.district, status: s.status, tel: maskStorePhone(snap?.tel ?? null), hours: snap?.hours ?? null,
          coop: month == null ? null : cv && ACTIVE_COOP.includes(cv) ? "已合作" : "未合作" } : null,
        lane: item?.lane ?? null, reason: item ? item.reason ?? (item.source === "手动" ? (item.salesEdit === "添加" ? "销售自己添加" : "运营手动添加") : null) : null,
        checks: cs.filter((c) => c.storeId === storeId).map((c) => {
          const rs = wd.recsOf(c);
          return {
            code: c.code, time: c.time, review: c.review, flags: c.flags, inPlan: c.inPlan,
            located: c.lat != null, distanceM: c.lat != null ? c.distanceM : null, accuracyM: c.lat != null ? c.accuracyM : null,
            result: c.result, note: c.note, gapReason: c.gapReason, promisedDate: c.promisedDate, answers: c.answers,
            recordings: { n: rs.length, seconds: rs.reduce((t, r) => t + r.seconds, 0) },
            photos: photos.filter((p) => p.checkinId === c.id).map((p) => ({ id: p.id, takenAt: p.known ? p.takenAt : null, expired: !!p.deletedAt })),
          };
        }),
      };
    }),
  }));
}
