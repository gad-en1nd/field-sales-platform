import { and, asc, desc, eq, gt, gte, inArray, isNull, lte, notInArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { canCheckin, canDoOps, canViewCheckin, canViewContact, canViewStore, visitScope } from "../access/policy.ts";
import { actorOf, deny, HttpError, notFound } from "../app.ts";
import type { Db } from "../db/client.ts";
import { openAt } from "../access/actor.ts";
import {
  auditLog, brandGroup, checkin, customer, customerMonth, customerStore, district, districtOwner, ledgerLine, ledgerPeriod, plan, planItem, recording, salesperson, signal,
  store, storeBrand, storeMonth, storeTagMonth,
} from "../db/schema/index.ts";
import { mondayAt, ymd } from "../domain/week.ts";
import { canCheckinHere } from "./sales.ts";
import { getSetting } from "../domain/settings.ts";
import { monthsBack, WINDOW } from "./data.ts";
import { tagMonth } from "./areas.ts";
import { cityByCode } from "./geo.ts";
import { hiddenFrom, historicalAnswers, visitCutoff } from "../access/visits.ts";
import { audit } from "../access/audit.ts";
import { maskStorePhone } from "../domain/store-phone.ts";
import { storeReport } from "../db/schema/index.ts";

/**
 * 门店：三种身份都看本城全部基本信息（不做金额权限）；
 * 拜访记录、录音按 visitScope；联系方式按 canViewContact。
 */
export const storeRoutes = (db: Db) => async (app: FastifyInstance) => {
  app.get("/api/stores", async (req) => {
    const q = z.object({ city: z.string(), view: z.enum(["map"]).optional() }).parse(req.query);
    const c = await cityByCode(db, q.city);
    const a = actorOf(req);
    if (!canViewStore(a, { cityId: c.id, districtId: null })) throw deny("看不到这座城市");
    const rows = await db.select({
      id: store.id, code: store.code, name: store.name, bizType: store.bizType, address: store.address,
      lng: store.lng, lat: store.lat, status: store.status, scale: store.scale, districtId: store.districtId,
    }).from(store).where(and(eq(store.cityId, c.id), isNull(store.outsideCity))).orderBy(asc(store.id)); // 外地店不上地图和门店列表
    // 账本合作标签（最新一个月）：地图上已合作的店画大点
    const month = await tagMonth(db, c.id);
    const coop = new Map(month ? (await db.select({ s: storeTagMonth.storeId, v: storeTagMonth.value }).from(storeTagMonth)
      .innerJoin(store, eq(store.id, storeTagMonth.storeId))
      .where(and(eq(store.cityId, c.id), eq(storeTagMonth.month, month), eq(storeTagMonth.tagKey, "coop")))).map((t) => [t.s, t.v as string]) : []);
    // 销售上报、还没审过的店只有上报人和运营看得到
    const mineRep = a.role === "sales" ? new Set((await db.select({ s: storeReport.storeId }).from(storeReport).where(eq(storeReport.reporterSpId, a.salespersonId ?? -1))).map((x) => x.s)) : null;
    return rows.filter((r) => !mineRep || (r.status !== "待审核" && r.status !== "驳回") || mineRep.has(r.id))
      .filter((r) => q.view !== "map" || (r.lng != null && r.lat != null))
      .map(({ id, ...r }) => {
        const tag = coop.get(id) ?? null;
        if (q.view === "map") {
          const { code, name, lng, lat, districtId, status, scale } = r;
          return { code, name, lng, lat, districtId, status, scale, coop: tag };
        }
        return { ...r, coop: tag, canCheckin: canCheckin(a, { cityId: c.id, districtId: r.districtId }) };
      });
  });

  async function detailStore(req: Parameters<typeof actorOf>[0]) {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const [s] = await db.select().from(store).where(eq(store.code, code));
    if (!s) throw notFound("没有这家店");
    const a = actorOf(req);
    if (!canViewStore(a, s)) throw deny("看不到这家店");
    if (await hiddenFrom(db, a, s)) throw notFound("没有这家店");
    return { s, a };
  }

  app.post("/api/stores/:code/phone", async (req, reply) => {
    const { s, a } = await detailStore(req);
    return db.transaction(async (t) => {
      await t.execute(sql`select pg_advisory_xact_lock(hashtextextended('store_phone:' || ${String(a.userId)}, 0))`);
      const [count] = await t.select({ n: sql<number>`count(*)::int` }).from(auditLog).where(and(
        eq(auditLog.actorUserId, a.userId), eq(auditLog.tableName, "store_phone"), eq(auditLog.action, "read"),
        gt(auditLog.at, sql`statement_timestamp() - interval '1 minute'`)));
      if (count!.n >= 10) throw new HttpError(429, "rate_limited", "查看电话过于频繁，请稍后再试");
      const [snapshot] = await t.select({ tel: storeMonth.tel }).from(storeMonth)
        .where(eq(storeMonth.storeId, s.id)).orderBy(desc(storeMonth.month)).limit(1);
      await audit(t as unknown as Db, a, { table: "store_phone", cityId: s.cityId, rowId: s.id, action: "read", after: { code: s.code } });
      reply.header("cache-control", "no-store");
      return { phone: snapshot?.tel ?? null };
    });
  });

  app.get("/api/stores/:code", async (req) => {
    const { s, a } = await detailStore(req);
    const [snap] = await db.select().from(storeMonth).where(eq(storeMonth.storeId, s.id)).orderBy(desc(storeMonth.month)).limit(1);
    const [d] = s.districtId ? await db.select({ name: district.name, code: district.code }).from(district).where(eq(district.id, s.districtId)) : [];
    const [own] = s.districtId ? await db.select({ code: salesperson.code, name: salesperson.name }).from(districtOwner)
      .innerJoin(salesperson, eq(salesperson.id, districtOwner.salespersonId))
      .where(and(eq(districtOwner.districtId, s.districtId), openAt(districtOwner.validFrom, districtOwner.validTo))) : [];
    const month = await tagMonth(db, s.cityId);
    const [coop] = month ? await db.select({ v: storeTagMonth.value }).from(storeTagMonth)
      .where(and(eq(storeTagMonth.storeId, s.id), eq(storeTagMonth.month, month), eq(storeTagMonth.tagKey, "coop"))) : [];

    const scope = visitScope(a, s);
    const now = new Date(), cutoff = await visitCutoff(db, a, s, now);
    const contact = canViewContact(a, s);
    const visits = scope === "none" ? [] : await db.select({
      code: checkin.code, salespersonId: checkin.salespersonId, salesperson: salesperson.name,
      deviceTime: checkin.deviceTime, serverTime: checkin.serverTime, distanceM: checkin.distanceM,
      reviewStatus: checkin.reviewStatus, reviewFlags: checkin.reviewFlags, result: checkin.result,
      note: checkin.note, answers: checkin.answers, contactPurgedAt: checkin.contactPurgedAt,
    }).from(checkin).leftJoin(salesperson, eq(salesperson.id, checkin.salespersonId))
      .where(eq(checkin.storeId, s.id)).orderBy(desc(checkin.serverTime));
    const recs = scope === "none" ? [] : await db.select({
      clientId: recording.clientId, salespersonId: recording.salespersonId, visitDate: recording.visitDate, startedAt: recording.startedAt,
      durationS: recording.durationS, status: recording.status, deletedAt: recording.deletedAt, expiresOn: recording.expiresOn,
    }).from(recording).where(eq(recording.storeId, s.id)).orderBy(desc(recording.startedAt));

    // 为什么去：本周计划里这家店的卡（销售只看已发布的、自己的）
    const [pi] = await db.select({ id: planItem.id, lane: planItem.lane, reason: planItem.reason, weekday: planItem.weekday, status: planItem.status, source: planItem.source,
      planStatus: plan.status, spId: plan.salespersonId, sp: salesperson.code, spName: salesperson.name })
      .from(planItem).innerJoin(plan, eq(plan.id, planItem.planId)).innerJoin(salesperson, eq(salesperson.id, plan.salespersonId))
      .where(and(eq(planItem.storeId, s.id), eq(plan.weekMonday, ymd(mondayAt(new Date()))), notInArray(planItem.status, ["失效", "跳过"]))).limit(1);
    const isOps = canDoOps(a, "data.view", s.cityId);
    const planCard = pi && (isOps || (pi.planStatus === "已发布" && pi.spId === a.salespersonId))
      ? { id: pi.id, lane: pi.lane, reason: pi.reason, weekday: pi.weekday, status: pi.status, source: pi.source, sp: pi.sp, spName: pi.spName } : null;
    // 用奶：对上这家店的终端客户，账本最近 WINDOW 个月（逐月箱数、月均、最近订货、断档 / 下滑）
    const [lp] = await db.select().from(ledgerPeriod).where(eq(ledgerPeriod.cityId, s.cityId));
    const cs = await db.select({ id: customer.id, name: customer.canonicalName }).from(customerStore).innerJoin(customer, eq(customer.id, customerStore.customerId))
      .where(and(eq(customerStore.storeId, s.id), eq(customer.cityId, s.cityId), isNull(customerStore.validTo), inArray(customer.kind, ["终端", "终端·连锁账户"])));
    let ledger = null;
    if (lp && cs.length) {
      const months = monthsBack(lp.periodEnd.slice(0, 7), WINDOW), ids = cs.map((c) => c.id);
      const cm = await db.select().from(customerMonth).where(and(inArray(customerMonth.customerId, ids), inArray(customerMonth.month, months)));
      // 只算收货在客户所在城市的行（与数据页同一口径）
      const dates = [...new Set((await db.selectDistinct({ d: ledgerLine.date }).from(ledgerLine).innerJoin(customer, and(eq(customer.id, ledgerLine.customerId), eq(customer.shipCity, ledgerLine.shipCity)))
        .where(and(inArray(ledgerLine.customerId, ids), eq(ledgerLine.excluded, false), gt(ledgerLine.amount, 0), gte(ledgerLine.date, `${months[0]}-01`), lte(ledgerLine.date, lp.periodEnd)))).map((x) => x.d))].sort();
      const mb = months.map((m) => cm.filter((r) => r.month === m).reduce((t, r) => t + Math.trunc(r.milkBox), 0));
      const first = months.findIndex((m) => cm.some((r) => r.month === m && r.orderDays > 0));
      const sig = await db.select({ kind: signal.kind, value: signal.value }).from(signal).where(and(inArray(signal.customerId, ids), eq(signal.month, lp.periodEnd.slice(0, 7))));
      const stableDays = (await getSetting(db, "stable_days")).value;
      const dn = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86400000;
      const last = dates.at(-1) ?? null, sum = (k: "milkAmt" | "coffeeAmt" | "auxAmt" | "otherAmt") => cm.reduce((t, r) => t + r[k], 0);
      const warn = sig.find((x) => x.kind === "断档");
      ledger = {
        customers: cs.map((c) => c.name), months, mb, end: lp.periodEnd,
        box: first < 0 ? 0 : Math.round((mb.reduce((t, v) => t + v, 0) / (months.length - first)) * 10) / 10,
        first: dates[0] ?? null, last, gap: last ? dn(lp.periodEnd) - dn(last) : null, days: dates.length,
        iv: dates.length >= stableDays ? Math.round(((dn(last!) - dn(dates[0]!)) / (dates.length - 1)) * 10) / 10 : null,
        warn: warn ? (warn.value as { gap?: number } | null)?.gap ?? true : null, drop: sig.some((x) => x.kind === "用量下滑"), boost: sig.some((x) => x.kind === "增强"),
        mix: { milk: sum("milkAmt"), coffee: sum("coffeeAmt"), aux: sum("auxAmt"), other: sum("otherAmt") },
      };
    }
    // 同品牌门店（品牌组）
    const [bg] = await db.select({ g: storeBrand.brandGroupId, name: brandGroup.name }).from(storeBrand).innerJoin(brandGroup, eq(brandGroup.id, storeBrand.brandGroupId))
      .where(and(eq(storeBrand.storeId, s.id), isNull(storeBrand.validTo)));
    const sibs = bg ? await db.select({ code: store.code, name: store.name, district: district.name }).from(storeBrand).innerJoin(store, eq(store.id, storeBrand.storeId))
      .leftJoin(district, eq(district.id, store.districtId))
      .where(and(eq(storeBrand.brandGroupId, bg.g), isNull(storeBrand.validTo), inArray(store.status, ["在营", "疑似关店"]))) : [];
    const sibCoop = month && sibs.length ? new Map((await db.select({ code: store.code, v: storeTagMonth.value }).from(storeTagMonth).innerJoin(store, eq(store.id, storeTagMonth.storeId))
      .where(and(eq(storeTagMonth.month, month), eq(storeTagMonth.tagKey, "coop"), inArray(store.code, sibs.map((x) => x.code))))).map((x) => [x.code, x.v as string])) : new Map<string, string>();

    return {
      plan: planCard, ledger, brand: bg ? { name: bg.name, stores: sibs.filter((x) => x.code !== s.code).map((x) => ({ ...x, coop: sibCoop.get(x.code) ?? null })) } : null,
      offlineReason: s.offlineReason, source: s.source, isOps,
      code: s.code, name: s.name, bizType: s.bizType, address: s.address, lng: s.lng, lat: s.lat,
      status: s.status, scale: s.scale, firstSeenMonth: s.firstSeenMonth, lastSeenMonth: s.lastSeenMonth,
      district: d ?? null, outsideCity: s.outsideCity, owner: own ?? null, coop: (coop?.v as string | undefined) ?? null,
      snapshot: snap ? { month: snap.month, tel: maskStorePhone(snap.tel), hours: snap.hours, rating: snap.rating, cost: snap.cost, paused: snap.paused } : null,
      // 其他标签（断档、下滑、用量档位）
      tags: month ? Object.fromEntries((await db.select({ k: storeTagMonth.tagKey, v: storeTagMonth.value }).from(storeTagMonth)
        .where(and(eq(storeTagMonth.storeId, s.id), eq(storeTagMonth.month, month)))).map((x) => [x.k, x.v])) : {},
      canCheckin: await canCheckinHere(db, a, s),
      canViewContact: contact,
      visits: visits.filter((v) => canViewCheckin(a, s, v, cutoff, now)).map(({ salespersonId: _sp, answers, ...v }) => ({
        ...v, answers: contact ? answers : historicalAnswers(answers),
      })),
      recordings: recs.filter((r) => canViewCheckin(a, s, { salespersonId: r.salespersonId, deviceTime: r.startedAt }, cutoff, now))
        .map(({ salespersonId: _sp, ...r }) => ({ ...r, expired: !!r.deletedAt || r.expiresOn <= ymd(now) })),
    };
  });
};
