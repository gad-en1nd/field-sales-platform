import { and, desc, eq, exists, gt, gte, inArray, ne, notInArray, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { audit } from "../access/audit.ts";
import { type Actor, canDoOps } from "../access/policy.ts";
import { actorOf, deny, HttpError, notFound } from "../app.ts";
import type { Db } from "../db/client.ts";
import { auditLog, checkin, checkinEdit, cooldown, district, ledgerPeriod, photo, plan, planItem, recording, salesperson, store } from "../db/schema/index.ts";
import { REJECT_REASON } from "../domain/enums.ts";
import { autoPassAt, reviewStatusAt } from "../domain/review.ts";
import { lockSp } from "../domain/plan.ts";
import { getSetting } from "../domain/settings.ts";
import { asOf, mondayAt, ymd } from "../domain/week.ts";
import { cityByCode } from "./geo.ts";

const tx = <T>(db: Db, f: (t: Db) => Promise<T>) => db.transaction((t) => f(t as unknown as Db));

/** 复核要用的阈值，抽屉里写“为什么待复核”时用 */
async function reviewRules(db: Db) {
  const v = async (k: Parameters<typeof getSetting>[1]) => (await getSetting(db, k)).value;
  const [radius, accMax, tripKm, tripKmh, photoMin, autoDays] = await Promise.all(
    [v("checkin_radius_m"), v("accuracy_max_m"), v("trip_km"), v("trip_kmh"), v("photo_gap_min"), v("review_auto_days")],
  );
  return { radius, accMax, tripKm, tripKmh, photoMin, autoDays };
}

/** 取一条打卡并检查是不是本城运营在审 */
async function checkinFor(db: Db, a: Actor, code: string, lockStore = false) {
  const query = db.select({ c: checkin, cityId: store.cityId }).from(checkin).innerJoin(store, eq(store.id, checkin.storeId)).where(eq(checkin.code, code));
  const [row] = await (lockStore ? query.for("no key update", { of: store }) : query);
  if (!row) throw notFound("没有这条打卡");
  if (!canDoOps(a, "checkin.review", row.cityId)) throw deny("只能复核本城的打卡");
  if (lockStore) {
    const [current] = await db.select().from(checkin).where(eq(checkin.id, row.c.id)).for("update");
    if (!current) throw notFound("没有这条打卡");
    return current;
  }
  return row.c;
}

async function reopenRejectedClosure(t: Db, a: Actor, c: typeof checkin.$inferSelect) {
  if (c.result !== "closed") return false;
  const [s] = await t.select().from(store).where(eq(store.id, c.storeId));
  if (s?.status !== "下线" || s.offlineReason !== "销售报关店" || !s.offlineAt) return false;
  const keepClosed = "驳回报关店打卡，保留后续关店依据";
  const [origin] = await t.select({ after: auditLog.after }).from(auditLog)
    .where(and(eq(auditLog.tableName, "store"), eq(auditLog.rowId, String(s.id)), inArray(auditLog.note, ["销售打卡报关店", keepClosed])))
    .orderBy(desc(auditLog.id)).limit(1);
  const closure = origin?.after as { sourceCheckinId?: number; offlineAt?: string } | undefined;
  // 旧版首次提交用同一个时间写入打卡和下线，旧版改结果没有可确认的打卡关联。
  const sourceMatches = closure?.offlineAt === s.offlineAt.toISOString()
    ? closure.sourceCheckinId === c.id : s.offlineAt.getTime() === c.serverTime.getTime();
  if (!sourceMatches) return false;
  const laterEdit = t.select({ id: checkinEdit.id }).from(checkinEdit).where(and(eq(checkinEdit.checkinId, checkin.id),
    eq(checkinEdit.field, "result"), sql`${checkinEdit.newValue} = '"closed"'::jsonb`, gte(checkinEdit.at, s.offlineAt)));
  const [later] = await t.select({ id: checkin.id }).from(checkin).where(and(
    eq(checkin.storeId, s.id), ne(checkin.id, c.id), eq(checkin.result, "closed"), ne(checkin.reviewStatus, "驳回"),
    or(gte(checkin.serverTime, s.offlineAt), exists(laterEdit)),
  )).orderBy(desc(checkin.serverTime), desc(checkin.id)).limit(1);
  if (later) {
    await audit(t, a, { table: "store", rowId: s.id, action: "update", before: { sourceCheckinId: c.id },
      after: { status: s.status, offlineReason: s.offlineReason, offlineAt: s.offlineAt, sourceCheckinId: later.id }, note: keepClosed });
    return false;
  }
  await t.update(store).set({ status: "在营", offlineReason: null, offlineAt: null }).where(eq(store.id, s.id));
  await audit(t, a, { table: "store", rowId: s.id, action: "update",
    before: { status: s.status, offlineReason: s.offlineReason, offlineAt: s.offlineAt }, after: { status: "在营", sourceCheckinId: c.id }, note: "驳回报关店打卡，恢复门店" });
  return true;
}

/** 打卡挂的计划项：本周的跟着复核结果走（驳回回到待拜访）；以前周的留给周日结算 */
async function setItem(t: Db, c: typeof checkin.$inferSelect, from: string[], to: string) {
  if (!c.planItemId) return;
  const [it] = await t.select({ id: planItem.id, status: planItem.status, monday: plan.weekMonday }).from(planItem)
    .innerJoin(plan, eq(plan.id, planItem.planId)).where(eq(planItem.id, c.planItemId));
  if (it && it.monday === ymd(mondayAt()) && from.includes(it.status)) await t.update(planItem).set({ status: to }).where(eq(planItem.id, it.id));
}

/**
 * 打卡复核：异常打卡先算有效；运营通过或驳回（必选原因），驳回后记录作废、冷却撤销、计划项回到待拜访；
 * 运营可撤销驳回；待复核超过 review_auto_days 天没审自动通过（懒判断）。
 */
export const checkRoutes = (db: Db) => async (app: FastifyInstance) => {
  app.get("/api/ops/checkins", async (req) => {
    const q = z.object({ city: z.string(), days: z.coerce.number().int().min(1).max(120).default(28) }).parse(req.query);
    const c = await cityByCode(db, q.city);
    if (!canDoOps(actorOf(req), "checkin.review", c.id)) throw deny("只有本城运营能看打卡复核");
    const rules = await reviewRules(db), now = new Date(), monday = mondayAt(now);
    // 至少覆盖本周和本月（顶部按人按月统计）
    const monthStart = new Date(`${ymd(now).slice(0, 7)}-01T00:00:00+08:00`);
    const since = new Date(Math.min(now.getTime() - q.days * 86400_000, monday.getTime(), monthStart.getTime()));

    const rows = await db.select({
      c: checkin, sp: { code: salesperson.code, name: salesperson.name, color: salesperson.color, avatarChar: salesperson.avatarChar },
      s: { code: store.code, name: store.name, lng: store.lng, lat: store.lat, status: store.status, offlineReason: store.offlineReason }, district: district.name,
    }).from(checkin)
      .innerJoin(store, eq(store.id, checkin.storeId)).innerJoin(salesperson, eq(salesperson.id, checkin.salespersonId))
      .leftJoin(district, eq(district.id, store.districtId))
      .where(and(eq(store.cityId, c.id), or(gte(checkin.serverTime, since), eq(checkin.reviewStatus, "待复核"))))
      .orderBy(desc(checkin.serverTime));
    const ids = rows.map((r) => r.c.id).concat(-1);
    const photos = await db.select({ id: photo.id, checkinId: photo.checkinId, takenAt: photo.takenAt, known: photo.takenAtKnown, source: photo.source, deletedAt: photo.deletedAt }).from(photo).where(inArray(photo.checkinId, ids));
    const recs = await db.select({ clientId: recording.clientId, storeId: recording.storeId, sp: recording.salespersonId, date: recording.visitDate, durationS: recording.durationS, checkinId: recording.checkinId, startedAt: recording.startedAt, status: recording.status, deletedAt: recording.deletedAt })
      .from(recording).innerJoin(store, eq(store.id, recording.storeId))
      .where(and(eq(store.cityId, c.id), gte(recording.startedAt, new Date(since.getTime() - 86400_000))));
    const codeById = new Map(rows.map((r) => [r.c.id, { code: r.c.code, serverTime: r.c.serverTime }]));

    return {
      rules, weekMonday: ymd(monday), month: ymd(now).slice(0, 7),
      recordingsThisWeek: recs.filter((r) => r.startedAt >= monday).length,
      rows: rows.map(({ c: k, sp, s, district: dn }) => {
        // 录音挂在“门店 + 日期 + 销售”上，先录后打卡也算这次拜访的
        const rs = recs.filter((r) => r.checkinId === k.id || (r.storeId === k.storeId && r.sp === k.salespersonId && r.date === ymd(k.deviceTime)));
        const review = reviewStatusAt(k, rules.autoDays, now);
        return {
          code: k.code, serverTime: k.serverTime, deviceTime: k.deviceTime, salesperson: sp,
          store: { ...s, district: dn }, inPlan: k.inPlan,
          addable: !k.inPlan && !k.planItemId && !k.mergedIntoId && k.result !== "closed" && k.deviceTime >= monday && !["待复核", "驳回"].includes(review),
          lng: k.lng, lat: k.lat, accuracyM: k.accuracyM, distanceM: k.distanceM,
          result: k.result, gapReason: k.gapReason, promisedDate: k.promisedDate, note: k.note, answers: k.answers,
          review, flags: k.reviewFlags, rejectReason: review === "驳回" ? k.rejectReason : null,
          autoPassAt: review === "待复核" ? autoPassAt(k.serverTime, rules.autoDays) : null,
          mergedInto: k.mergedIntoId ? codeById.get(k.mergedIntoId) ?? null : null,
          photos: photos.filter((p) => p.checkinId === k.id).map((p) => ({ id: p.id, takenAt: p.known ? p.takenAt : null, source: p.source, expired: !!p.deletedAt })),
          recordings: { n: rs.length, seconds: rs.reduce((t, r) => t + (r.durationS ?? 0), 0),
            list: rs.map((r) => ({ clientId: r.clientId, startedAt: r.startedAt, durationS: r.durationS, playable: r.status === "已上传" && !r.deletedAt })) },
        };
      }),
    };
  });

  // 左侧导航的红色角标：待复核积压，超时自动通过的不算
  app.get("/api/ops/badges", async (req) => {
    const q = z.object({ city: z.string() }).parse(req.query);
    const c = await cityByCode(db, q.city);
    if (!canDoOps(actorOf(req), "checkin.review", c.id)) throw deny();
    const { autoDays } = await reviewRules(db);
    const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(checkin).innerJoin(store, eq(store.id, checkin.storeId))
      .where(and(eq(store.cityId, c.id), eq(checkin.reviewStatus, "待复核"), gt(checkin.serverTime, new Date(Date.now() - autoDays * 86400_000))));
    // 月度更新待确认：本月的变更待确认；没审的销售上报新店单独数，进今日待办
    const [m] = await db.execute<{ n: number }>(sql`select count(*) as n from change ch join month_update mu on mu.id = ch.month_update_id
        where mu.city_id = ${c.id} and ch.confirm_status = '待确认'`).then((x) => x.rows);
    const [rp] = await db.execute<{ n: number }>(sql`select count(*) as n from store_report r join store s on s.id = r.store_id where s.city_id = ${c.id} and r.result is null`).then((x) => x.rows);
    return { checks: r!.n, update: Number(m?.n ?? 0), reports: Number(rp?.n ?? 0) };
  });

  // 今日待办：本周还没跑的保供预警卡（其余待办用复核、月度更新的现有接口）
  app.get("/api/ops/todo", async (req) => {
    const q = z.object({ city: z.string() }).parse(req.query);
    const c = await cityByCode(db, q.city);
    if (!canDoOps(actorOf(req), "plan.manage", c.id)) throw deny();
    const rows = await db.select({ id: planItem.id, reason: planItem.reason, weekday: planItem.weekday, store: store.code, name: store.name, district: district.name, sp: salesperson.name, spCode: salesperson.code }).from(planItem)
      .innerJoin(plan, eq(plan.id, planItem.planId)).innerJoin(store, eq(store.id, planItem.storeId)).innerJoin(salesperson, eq(salesperson.id, plan.salespersonId))
      .leftJoin(district, eq(district.id, store.districtId))
      .where(and(eq(store.cityId, c.id), eq(plan.weekMonday, ymd(mondayAt())), eq(plan.status, "已发布"), eq(planItem.lane, "1"), eq(planItem.status, "待拜访")))
      .orderBy(salesperson.code, planItem.weekday, planItem.id);
    const [lp] = await db.select({ end: ledgerPeriod.periodEnd }).from(ledgerPeriod).where(eq(ledgerPeriod.cityId, c.id));
    return { alerts: rows.map((x) => ({ ...x, reason: asOf(x.reason, lp?.end) })) };
  });

  app.post("/api/ops/checkins/:code/review", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const body = z.union([
      z.object({ action: z.literal("pass") }),
      z.object({ action: z.literal("reject"), reason: z.enum(REJECT_REASON) }),
    ]).parse(req.body);
    const a = actorOf(req);
    const { autoDays } = await reviewRules(db);
    return tx(db, async (t) => {
      const c = await checkinFor(t, a, code, true), now = new Date();
      const st = reviewStatusAt(c, autoDays, now);
      if (st !== "待复核") throw new HttpError(409, "conflict", st === "超时自动通过" ? `超过 ${autoDays} 天没审，已自动通过` : `这条打卡已是“${st}”`);
      let reopened = false;
      if (body.action === "pass") {
        await t.update(checkin).set({ reviewStatus: "通过", reviewerId: a.userId, reviewedAt: now }).where(eq(checkin.id, c.id));
        await setItem(t, c, ["已打卡·待复核"], "已打卡");
      } else {
        await t.update(checkin).set({ reviewStatus: "驳回", reviewerId: a.userId, reviewedAt: now, rejectReason: body.reason, rejectRevoked: false }).where(eq(checkin.id, c.id));
        await t.update(cooldown).set({ revokedAt: now }).where(and(eq(cooldown.sourceCheckinId, c.id)));
        await setItem(t, c, ["已打卡", "已打卡·待复核"], "待拜访");
        reopened = await reopenRejectedClosure(t, a, c);
      }
      await audit(t, a, { table: "checkin", rowId: c.id, action: "update", before: { reviewStatus: c.reviewStatus },
        after: { reviewStatus: body.action === "pass" ? "通过" : "驳回", ...(body.action === "reject" ? { rejectReason: body.reason } : {}) } });
      return { ok: true, reopened };
    });
  });

  // 撤销通过：刚点的通过点错了，回到待复核
  app.post("/api/ops/checkins/:code/unpass", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const a = actorOf(req);
    const c = await checkinFor(db, a, code);
    if (c.reviewStatus !== "通过") throw new HttpError(409, "conflict", "这条打卡不是复核通过的状态");
    await tx(db, async (t) => {
      await t.update(checkin).set({ reviewStatus: "待复核", reviewerId: null, reviewedAt: null }).where(eq(checkin.id, c.id));
      await setItem(t, c, ["已打卡"], "已打卡·待复核");
      await audit(t, a, { table: "checkin", rowId: c.id, action: "update", before: { reviewStatus: "通过" }, after: { reviewStatus: "待复核" }, note: "撤销通过" });
    });
    return { ok: true };
  });

  // 撤销驳回：回到待复核，冷却恢复（自动通过的时钟仍从打卡时算）
  app.post("/api/ops/checkins/:code/unreject", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const a = actorOf(req);
    const c = await checkinFor(db, a, code);
    if (c.reviewStatus !== "驳回") throw new HttpError(409, "conflict", "这条打卡没有被驳回");
    await tx(db, async (t) => {
      await t.update(checkin).set({ reviewStatus: "待复核", rejectRevoked: true, reviewerId: a.userId, reviewedAt: new Date() }).where(eq(checkin.id, c.id));
      await t.update(cooldown).set({ revokedAt: null }).where(eq(cooldown.sourceCheckinId, c.id));
      await setItem(t, c, ["待拜访"], "已打卡·待复核");
      await audit(t, a, { table: "checkin", rowId: c.id, action: "update", before: { reviewStatus: "驳回", rejectReason: c.rejectReason }, after: { reviewStatus: "待复核" }, note: "撤销驳回" });
    });
    return { ok: true };
  });

  // 计划外打卡补入本周计划：只限本周的拜访；运营点这一下就是审核，之后才计入完成数。待复核的先通过
  app.post("/api/ops/checkins/:code/add-to-plan", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const a = actorOf(req);
    const c = await checkinFor(db, a, code);
    const now = new Date(), mon = mondayAt(now), { autoDays } = await reviewRules(db), st = reviewStatusAt(c, autoDays, now);
    if (c.inPlan || c.planItemId) throw new HttpError(409, "conflict", "这条打卡已经在计划里");
    if (c.deviceTime < mon) throw new HttpError(409, "conflict", "只有本周的拜访能补入本周计划");
    if (c.mergedIntoId) throw new HttpError(409, "conflict", "这条打卡已并入同一天的另一次打卡");
    if (st === "待复核") throw new HttpError(409, "conflict", "这条打卡还没复核，通过后才能补入计划");
    if (st === "驳回") throw new HttpError(409, "conflict", "驳回的打卡不能补入计划");
    return tx(db, async (t) => {
      await lockSp(t, c.salespersonId);
      const [p] = await t.select().from(plan).where(and(eq(plan.salespersonId, c.salespersonId), eq(plan.weekMonday, ymd(mon)), eq(plan.status, "已发布")));
      if (!p) throw new HttpError(409, "conflict", "这位销售本周还没有计划");
      const day = Math.floor((c.deviceTime.getTime() - mon.getTime()) / 86400_000);
      const [old] = await t.select().from(planItem).where(and(eq(planItem.planId, p.id), eq(planItem.storeId, c.storeId), notInArray(planItem.status, ["跳过", "失效"])));
      let itemId: number;
      if (old) {
        await t.update(planItem).set({ status: "已打卡" }).where(eq(planItem.id, old.id));
        itemId = old.id;
      } else {
        const [last] = await t.select({ seq: planItem.seq }).from(planItem).where(eq(planItem.planId, p.id)).orderBy(desc(planItem.seq)).limit(1);
        const [it] = await t.insert(planItem).values({ planId: p.id, storeId: c.storeId, lane: "m", reason: null, weekday: day + 1, seq: (last?.seq ?? 0) + 1, source: "手动", status: "已打卡", createdBy: a.userId }).returning();
        itemId = it!.id;
      }
      await t.update(checkin).set({ inPlan: true, planItemId: itemId }).where(eq(checkin.id, c.id));
      await audit(t, a, { table: "checkin", rowId: c.id, action: "update", before: { inPlan: false }, after: { inPlan: true, planItemId: itemId, created: !old, prevStatus: old?.status ?? null }, note: "计划外打卡补入计划" });
      return { ok: true, created: !old, day };
    });
  });

  // 撤销补入：打卡回到计划外；为它新建的卡收回，原来就有的卡回到原状态
  app.post("/api/ops/checkins/:code/remove-from-plan", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const a = actorOf(req);
    const c = await checkinFor(db, a, code);
    const [log] = await db.select({ after: auditLog.after }).from(auditLog)
      .where(and(eq(auditLog.tableName, "checkin"), eq(auditLog.rowId, String(c.id)), eq(auditLog.note, "计划外打卡补入计划"))).orderBy(desc(auditLog.id)).limit(1);
    if (!c.inPlan || !c.planItemId || !log) throw new HttpError(409, "conflict", "这条打卡不是补入计划的");
    const info = log.after as { created: boolean; prevStatus: string | null };
    await tx(db, async (t) => {
      await t.update(checkin).set({ inPlan: false, planItemId: null }).where(eq(checkin.id, c.id));
      await t.update(planItem).set(info.created ? { status: "失效", invalidReason: "撤销补入" } : { status: info.prevStatus ?? "待拜访" }).where(eq(planItem.id, c.planItemId!));
      await audit(t, a, { table: "checkin", rowId: c.id, action: "update", before: { inPlan: true }, after: { inPlan: false }, note: "撤销补入计划" });
    });
    return { ok: true };
  });
};
