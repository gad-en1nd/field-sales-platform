import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { openAt } from "../access/actor.ts";
import { audit } from "../access/audit.ts";
import { type Actor, canDoOps } from "../access/policy.ts";
import { actorOf, deny, HttpError, notFound } from "../app.ts";
import type { Db } from "../db/client.ts";
import {
  checkin, city, customer, customerStore, district, districtOwner, handover, ledgerPeriod, plan, planItem, salesperson, signal, store,
  storeTagMonth, userRole,
} from "../db/schema/index.ts";
import { nextCode } from "../domain/codes.ts";
import { pullDistrict } from "../domain/plan.ts";
import { isoWeekday, mondayAt, ymd } from "../domain/week.ts";
import { cityByCode } from "./geo.ts";

/** 算“已合作”的账本标签：曾经合作、同品牌已合作都不算 */
export const ACTIVE_COOP = ["coop_multi", "coop_milk_only", "coop_aux_only", "coop_other"];
const LIVE = ["在营", "疑似关店"];

const tx = <T>(db: Db, f: (t: Db) => Promise<T>) => db.transaction((t) => f(t as unknown as Db));

/** 账本标签最新的月份（城市的账本截止月），没导过账本为 null */
export async function tagMonth(db: Db, cityId: number) {
  const [p] = await db.select({ end: ledgerPeriod.periodEnd }).from(ledgerPeriod).where(eq(ledgerPeriod.cityId, cityId));
  return p ? p.end.slice(0, 7) : null;
}

/** 一座城在营门店的合作标签与保供预警，片区统计和交接清单共用。全国连锁没合作的不算 */
async function cityStores(db: Db, cityId: number, districtId?: number, cutoff?: Date, monthAt?: string | null) {
  const month = monthAt === undefined ? await tagMonth(db, cityId) : monthAt;
  const rows = await db.select({ id: store.id, districtId: store.districtId, scale: store.scale }).from(store)
    .where(and(eq(store.cityId, cityId), inArray(store.status, LIVE), isNull(store.outsideCity), districtId ? eq(store.districtId, districtId) : undefined, cutoff ? lte(store.createdAt, cutoff) : undefined));
  const tags = month ? await db.select({ s: storeTagMonth.storeId, k: storeTagMonth.tagKey, v: storeTagMonth.value }).from(storeTagMonth)
    .innerJoin(store, eq(store.id, storeTagMonth.storeId))
    .where(and(eq(store.cityId, cityId), eq(storeTagMonth.month, month), inArray(storeTagMonth.tagKey, ["coop", "warn", "drop"]))) : [];
  const coop = new Set(tags.filter((t) => t.k === "coop" && ACTIVE_COOP.includes(t.v as string)).map((t) => t.s));
  const warn = new Set(tags.filter((t) => t.k !== "coop").map((t) => t.s));
  return rows.filter((s) => s.scale !== "全国连锁" || coop.has(s.id)).map((s) => ({ ...s, coop: coop.has(s.id), warn: warn.has(s.id) }));
}

type SpLite = { code: string; name: string; color: string | null; avatarChar: string | null };
const spLite = (s: typeof salesperson.$inferSelect | undefined): SpLite | null =>
  s ? { code: s.code, name: s.name, color: s.color, avatarChar: s.avatarChar } : null;

/** 交接此刻的状态：待生效的到点就算已生效（懒判断，不用定时任务） */
export const handoverStatus = (h: { status: string; effectiveAt: Date }, now = new Date()) =>
  h.status === "待生效" && h.effectiveAt <= now ? "已生效" : h.status;

/**
 * 立即生效时，原负责人本周还没跑的卡：转给接手人（来源“交接”），原卡标失效；
 * 改为未分配时只标失效。返回转过去的张数。
 */
async function moveCards(t: Db, h: { id: number; districtId: number; fromSpId: number | null; toSpId: number | null }, a: Actor, now: Date) {
  if (!h.fromSpId) { // 原来未分配：这个区县的 ① ② 排进接手人本周计划
    if (!h.toSpId) return 0;
    const [d] = await t.select({ cityId: district.cityId }).from(district).where(eq(district.id, h.districtId));
    return pullDistrict(t, d!.cityId, h.toSpId, h.districtId, h.id, a.userId, now);
  }
  const monday = ymd(mondayAt(now));
  const cards = await t.select({ it: planItem }).from(planItem)
    .innerJoin(plan, eq(plan.id, planItem.planId)).innerJoin(store, eq(store.id, planItem.storeId))
    .where(and(eq(plan.salespersonId, h.fromSpId), eq(plan.weekMonday, monday), eq(store.districtId, h.districtId), eq(planItem.status, "待拜访")));
  if (!cards.length) return 0;
  await t.update(planItem).set({ status: "失效", invalidReason: h.toSpId ? "交接转出" : "区县改为未分配" })
    .where(inArray(planItem.id, cards.map((c) => c.it.id)));
  if (!h.toSpId) return 0;
  let [bp] = await t.select().from(plan).where(and(eq(plan.salespersonId, h.toSpId), eq(plan.weekMonday, monday)));
  if (!bp) [bp] = await t.insert(plan).values({ salespersonId: h.toSpId, weekMonday: monday, status: "已发布", publishedAt: now, createdBy: a.userId }).returning();
  const today = isoWeekday(now);
  await t.insert(planItem).values(cards.map(({ it }) => ({
    planId: bp!.id, storeId: it.storeId, lane: it.lane, reason: it.reason, weekday: it.weekday && it.weekday >= today ? it.weekday : today,
    source: "交接", handoverId: h.id, fromSpId: h.fromSpId, carriedFromItemId: it.id, createdBy: a.userId,
  })));
  return cards.length;
}

/**
 * 片区与交接：整区分配，一个区县只归一位销售；改负责人默认下周一生效、本周照常，
 * 紧急情况立即生效。下周一生效的交接建好时就写好负责人记录（A 到下周一止，B 从下周一起），到点自然切换。
 */
export const areaRoutes = (db: Db) => async (app: FastifyInstance) => {
  // 片区页：各区县统计、负责人、交接，销售名单
  app.get("/api/ops/areas", async (req) => {
    const q = z.object({ city: z.string() }).parse(req.query);
    const c = await cityByCode(db, q.city);
    const a = actorOf(req);
    if (!canDoOps(a, "district.assign", c.id)) throw deny("只有本城运营能看片区页");
    const now = new Date(), monday = mondayAt(now), nextMonday = mondayAt(now, 1);

    const ds = await db.select().from(district).where(eq(district.cityId, c.id)).orderBy(asc(district.adcode));
    const sps = await db.select().from(salesperson).where(eq(salesperson.cityId, c.id)).orderBy(asc(salesperson.id));
    const spById = new Map(sps.map((s) => [s.id, s]));
    const owners = await db.select().from(districtOwner)
      .where(and(inArray(districtOwner.districtId, ds.map((d) => d.id).concat(-1)), openAt(districtOwner.validFrom, districtOwner.validTo, now)));
    const ownerOf = new Map(owners.map((o) => [o.districtId, o.salespersonId]));
    const hs = await db.select().from(handover).where(and(inArray(handover.districtId, ds.map((d) => d.id).concat(-1)), gte(handover.createdAt, monday)))
      .orderBy(asc(handover.createdAt));
    const pendings = await db.select().from(handover)
      .where(and(inArray(handover.districtId, ds.map((d) => d.id).concat(-1)), eq(handover.status, "待生效"), gt(handover.effectiveAt, now)));
    const stores = await cityStores(db, c.id);
    const stops = await db.select({ sp: plan.salespersonId, d: store.districtId, n: sql<number>`count(*)::int` }).from(planItem)
      .innerJoin(plan, eq(plan.id, planItem.planId)).innerJoin(store, eq(store.id, planItem.storeId))
      .where(and(eq(plan.weekMonday, ymd(monday)), sql`${planItem.status} <> '失效'`)).groupBy(plan.salespersonId, store.districtId);
    const opened = new Set((await db.select({ sp: userRole.salespersonId }).from(userRole)
      .where(and(inArray(userRole.salespersonId, sps.map((s) => s.id).concat(-1)), openAt(userRole.validFrom, userRole.validTo, now)))).map((r) => r.sp));

    const districts = ds.map((d) => {
      const own = ownerOf.get(d.id) ?? null, ss = stores.filter((s) => s.districtId === d.id);
      const p = pendings.find((h) => h.districtId === d.id);
      const done = hs.filter((h) => h.districtId === d.id && handoverStatus(h, now) === "已生效" && h.effectiveAt >= monday).at(-1);
      return {
        code: d.code, name: d.name, center: d.center,
        owner: own ? spLite(spById.get(own)) : null,
        stores: ss.length, coop: ss.filter((s) => s.coop).length, warn: ss.filter((s) => s.warn).length,
        weekStops: own ? stops.filter((x) => x.sp === own && x.d === d.id).reduce((t, x) => t + x.n, 0) : 0,
        pending: p ? { code: p.code, to: spLite(spById.get(p.toSpId ?? -1)), effectiveAt: p.effectiveAt } : null,
        recent: done ? { code: done.code, from: spLite(spById.get(done.fromSpId ?? -1)), to: spLite(spById.get(done.toSpId ?? -1)), at: done.effectiveAt, movedCards: done.movedCards } : null,
      };
    });
    return {
      month: await tagMonth(db, c.id), weekMonday: ymd(monday), nextMonday: ymd(nextMonday), canEdit: true,
      districts,
      team: sps.filter((s) => s.status !== "已删除").map((s) => ({
        ...spLite(s)!, status: s.status, hasAccount: opened.has(s.id),
        districts: ds.filter((d) => ownerOf.get(d.id) === s.id).map((d) => d.code),
        stores: stores.filter((x) => x.districtId != null && ownerOf.get(x.districtId) === s.id).length,
      })),
    };
  });

  // 改负责人：to 为空 = 改为未分配；同区县还没生效的交接会被这次替换（撤销）
  app.post("/api/ops/handovers", async (req) => {
    const body = z.object({ district: z.string(), to: z.string().nullable(), mode: z.enum(["下周一", "立即"]) }).parse(req.body);
    const a = actorOf(req);
    const [d] = await db.select().from(district).where(eq(district.code, body.district));
    if (!d) throw notFound("没有这个区县");
    const [cty] = await db.select({ code: city.code }).from(city).where(eq(city.id, d.cityId));
    if (!canDoOps(a, "district.assign", d.cityId)) throw deny("只能改本城区县的负责人");
    let to: typeof salesperson.$inferSelect | undefined;
    if (body.to) {
      [to] = await db.select().from(salesperson).where(eq(salesperson.code, body.to));
      if (!to || to.cityId !== d.cityId) throw new HttpError(400, "bad_request", "销售档案不在这座城市");
      if (to.status !== "在职") throw new HttpError(409, "conflict", "这位销售已离职");
    }
    return tx(db, async (t) => {
      await t.select({ id: district.id }).from(district).where(eq(district.id, d.id)).for("update");
      const now = new Date(), at = body.mode === "立即" ? now : mondayAt(now, 1);
      // 先撤掉这个区县还没生效的交接，负责人记录回到交接前
      const olds = await t.select().from(handover).where(and(eq(handover.districtId, d.id), eq(handover.status, "待生效"), gt(handover.effectiveAt, now)));
      for (const h of olds) await undoPending(t, a, h, now);

      const [cur] = await t.select().from(districtOwner).where(and(eq(districtOwner.districtId, d.id), openAt(districtOwner.validFrom, districtOwner.validTo, now)));
      if ((cur?.salespersonId ?? null) === (to?.id ?? null)) {
        if (olds.length) return { code: null, status: "已撤销", movedCards: 0 };
        throw new HttpError(409, "conflict", to ? "已经是这位销售负责" : "这个区县本来就没有负责人");
      }
      const code = await nextCode(t, "handover", cty!.code);
      const [h] = await t.insert(handover).values({
        code, districtId: d.id, fromSpId: cur?.salespersonId ?? null, toSpId: to?.id ?? null, mode: body.mode, effectiveAt: at,
        status: body.mode === "立即" ? "已生效" : "待生效", operatorId: a.userId,
      }).returning();
      if (cur) await t.update(districtOwner).set({ validTo: at }).where(eq(districtOwner.id, cur.id));
      if (to) await t.insert(districtOwner).values({ districtId: d.id, salespersonId: to.id, validFrom: at, handoverId: h!.id, createdBy: a.userId });
      const moved = body.mode === "立即" ? await moveCards(t, h!, a, now) : 0;
      if (moved) await t.update(handover).set({ movedCards: moved }).where(eq(handover.id, h!.id));
      await audit(t, a, { table: "handover", rowId: h!.id, action: "insert", after: { ...h, movedCards: moved } });
      return { code, status: h!.status, effectiveAt: at, movedCards: moved };
    });
  });

  // 撤销还没生效的交接
  app.post("/api/ops/handovers/:code/cancel", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const a = actorOf(req);
    const [h] = await db.select().from(handover).where(eq(handover.code, code));
    if (!h) throw notFound("没有这次交接");
    const [d] = await db.select().from(district).where(eq(district.id, h.districtId));
    if (!canDoOps(a, "district.assign", d!.cityId)) throw deny();
    await tx(db, async (t) => {
      await t.select({ id: district.id }).from(district).where(eq(district.id, h.districtId)).for("update");
      const [current] = await t.select().from(handover).where(eq(handover.id, h.id));
      const now = new Date();
      if (!current || handoverStatus(current, now) !== "待生效") throw new HttpError(409, "conflict", "这次交接已经生效或撤销，不能再撤");
      await undoPending(t, a, current, now);
    });
    return { ok: true };
  });

  // 交接清单：运营、交出和接手的销售都能看
  app.get("/api/handovers/:code", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const a = actorOf(req);
    const [h] = await db.select().from(handover).where(eq(handover.code, code));
    if (!h) throw notFound("没有这次交接");
    const [d] = await db.select().from(district).where(eq(district.id, h.districtId));
    const isParty = a.role === "sales" && a.salespersonId != null && [h.fromSpId, h.toSpId].includes(a.salespersonId);
    if (!a.cityIds.includes(d!.cityId) || !(canDoOps(a, "district.assign", d!.cityId) || isParty)) throw deny();
    const now = new Date(), status = handoverStatus(h, now);
    const sps = new Map((await db.select().from(salesperson).where(eq(salesperson.cityId, d!.cityId))).map((s) => [s.id, s]));
    const cutoff = new Date(Math.min(now.getTime(), h.effectiveAt.getTime(), h.cancelledAt?.getTime() ?? Infinity));
    const [asOfMonth] = await db.select({ month: storeTagMonth.month }).from(storeTagMonth).innerJoin(store, eq(store.id, storeTagMonth.storeId))
      .where(and(eq(store.cityId, d!.cityId), eq(storeTagMonth.source, "ledger"), lte(storeTagMonth.month, ymd(cutoff).slice(0, 7))))
      .orderBy(desc(storeTagMonth.month)).limit(1);
    const month = asOfMonth?.month ?? null;
    const ss = await cityStores(db, d!.cityId, d!.id, cutoff, month);
    const storeIds = ss.map((s) => s.id).concat(-1);
    const names = new Map((await db.select({ id: store.id, code: store.code, name: store.name }).from(store).where(inArray(store.id, storeIds))).map((s) => [s.id, s]));
    const ref = (id: number) => ({ code: names.get(id)!.code, name: names.get(id)!.name });

    // ① ② 老客：最新一个月的信号，挂在本区县门店上的客户
    const old = month ? await db.select({ storeId: customerStore.storeId, kind: signal.kind, reason: signal.reason, customer: customer.canonicalName }).from(signal)
      .innerJoin(customerStore, and(eq(customerStore.customerId, signal.customerId), lte(customerStore.validFrom, cutoff), or(isNull(customerStore.validTo), gt(customerStore.validTo, cutoff))))
      .innerJoin(customer, eq(customer.id, signal.customerId))
      .where(and(eq(signal.month, month), eq(customer.cityId, d!.cityId), lte(signal.createdAt, cutoff), inArray(signal.kind, ["断档", "用量下滑", "增强"]), inArray(customerStore.storeId, storeIds))) : [];
    // 有意向 / 约了下次：每家店最近一次有效打卡的结果
    const last = await db.selectDistinctOn([checkin.storeId], {
      storeId: checkin.storeId, result: checkin.result, promisedDate: checkin.promisedDate, sp: checkin.salespersonId, at: checkin.serverTime, review: checkin.reviewStatus,
    }).from(checkin).where(and(inArray(checkin.storeId, storeIds), sql`${checkin.reviewStatus} <> '驳回'`, isNull(checkin.mergedIntoId), lt(checkin.deviceTime, cutoff), lte(checkin.serverTime, cutoff)))
      .orderBy(checkin.storeId, desc(checkin.deviceTime), desc(checkin.id));
    const undone = h.fromSpId && status === "待生效" ? await db.select({ storeId: planItem.storeId, lane: planItem.lane, weekday: planItem.weekday }).from(planItem)
      .innerJoin(plan, eq(plan.id, planItem.planId))
      .where(and(eq(plan.salespersonId, h.fromSpId), eq(plan.weekMonday, ymd(mondayAt(cutoff))), eq(planItem.status, "待拜访"), inArray(planItem.storeId, storeIds))) :
      status === "已生效" ? await db.select({ storeId: planItem.storeId, lane: planItem.lane, weekday: planItem.weekday }).from(planItem)
        .where(and(eq(planItem.handoverId, h.id), inArray(planItem.storeId, storeIds))) : [];
    const pendC = h.fromSpId ? await db.select({ storeId: checkin.storeId, flags: checkin.reviewFlags }).from(checkin)
      .where(and(eq(checkin.salespersonId, h.fromSpId), eq(checkin.reviewStatus, "待复核"), lt(checkin.deviceTime, cutoff), lte(checkin.serverTime, cutoff), inArray(checkin.storeId, storeIds))) : [];

    return {
      code: h.code, district: { code: d!.code, name: d!.name }, mode: h.mode, status, effectiveAt: h.effectiveAt, movedCards: h.movedCards,
      from: spLite(sps.get(h.fromSpId ?? -1)), to: spLite(sps.get(h.toSpId ?? -1)),
      note: h.note, canEditNote: isParty && a.salespersonId === h.fromSpId,
      stores: ss.length, coop: ss.filter((s) => s.coop).length,
      old: old.filter((o) => o.storeId != null).map((o) => ({ store: ref(o.storeId!), lane: o.kind === "增强" ? 2 : 1, kind: o.kind, reason: o.reason, customer: o.customer })),
      hot: last.filter((c) => c.result === "meet_yes" || c.result === "follow")
        .map((c) => ({ store: ref(c.storeId), result: c.result, promisedDate: c.promisedDate, salesperson: sps.get(c.sp)?.name ?? null, at: c.at })),
      undone: undone.map((u) => ({ store: ref(u.storeId), lane: u.lane, weekday: u.weekday })),
      pendingChecks: pendC.map((c) => ({ store: ref(c.storeId), flags: c.flags })),
    };
  });

  // 交接说明：交出的销售填，选填
  app.post("/api/handovers/:code/note", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const { note } = z.object({ note: z.string().max(500) }).parse(req.body);
    const a = actorOf(req);
    const [h] = await db.select().from(handover).where(eq(handover.code, code));
    if (!h) throw notFound("没有这次交接");
    const [d] = await db.select({ cityId: district.cityId }).from(district).where(eq(district.id, h.districtId));
    if (!d || !a.cityIds.includes(d.cityId) || a.role !== "sales" || a.salespersonId == null || a.salespersonId !== h.fromSpId) throw deny("交接说明由交出的销售填写");
    await tx(db, async (t) => {
      await t.update(handover).set({ note: note.trim() || null }).where(eq(handover.id, h.id));
      await audit(t, a, { table: "handover", rowId: h.id, action: "update", before: { note: h.note }, after: { note: note.trim() || null } });
    });
    return { ok: true };
  });
};

/** 撤销一次还没生效的交接：删掉接手人那条未来的负责人记录，原负责人的记录重新放开 */
async function undoPending(t: Db, a: Actor, h: typeof handover.$inferSelect, now: Date) {
  await t.delete(districtOwner).where(and(eq(districtOwner.handoverId, h.id), gt(districtOwner.validFrom, now)));
  if (h.fromSpId) {
    await t.update(districtOwner).set({ validTo: null })
      .where(and(eq(districtOwner.districtId, h.districtId), eq(districtOwner.salespersonId, h.fromSpId), eq(districtOwner.validTo, h.effectiveAt), lt(districtOwner.validFrom, h.effectiveAt)));
  }
  await t.update(handover).set({ status: "已撤销", cancelledAt: now, cancelledBy: a.userId }).where(eq(handover.id, h.id));
  await audit(t, a, { table: "handover", rowId: h.id, action: "update", before: { status: h.status }, after: { status: "已撤销" } });
}
