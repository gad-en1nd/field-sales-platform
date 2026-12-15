// 排计划引擎：泳道候选、分天、草稿 / 发布 / 结算。
// 不用定时任务：到点后第一次有人读时补做——到生成日后读下周时生成草稿，周一起读本周时发布并结算上周。
import { and, desc, eq, gte, inArray, isNull, lt, max, ne, sql } from "drizzle-orm";
import { openAt } from "../access/actor.ts";
import type { Db } from "../db/client.ts";
import {
  brandGroup, checkin, cooldown, monthUpdate, customer, customerMonth, customerStore, districtOwner, plan, planItem, quota, signal, skip, store,
  storeBrand, storeMonth, storeTagMonth,
} from "../db/schema/index.ts";
import { FOLLOW } from "./checkin.ts";
import { getSetting } from "./settings.ts";
import { draftOpensAt, isoWeekday, mondayAt, ymd } from "./week.ts";

const DAY = 86400_000;
export const ACTIVE_COOP = ["coop_multi", "coop_milk_only", "coop_aux_only", "coop_other"];
const LIVE = ["在营", "疑似关店"];
/** 系统只自动排单店；本地多店、中央厨房只能由运营手动加 */
const AUTO_SCALE = "单店";
/** 只算有效拜访：驳回的不算 */
const validCheck = ne(checkin.reviewStatus, "驳回");

export type Cand = {
  storeId: number; lane: string; reason: string; day?: number; // day：0–6，约定日的卡固定在那天
  carriedFromItemId?: number;
};
export type OpsSignal = { customer: string; kind: string; reason: string; store: string | null; why: string };

const monFrom = (s: string) => new Date(`${s}T00:00:00+08:00`);
/** 排计划的分界（演示值）：断档多少天以内算“刚断档”、新店抢先排几个月、有意向的往回看多少天 */
const FRESH_GAP_DAYS = 20, NEW_STORE_MONTHS = 3, FOLLOW_LOOKBACK_DAYS = 45;
const prevMonth = (m: string) => { const [y, mm] = m.split("-").map(Number); return mm === 1 ? `${y! - 1}-12` : `${y}-${String(mm! - 1).padStart(2, "0")}`; };
const mdTxt = (s: string) => `${+s.slice(5, 7)}/${+s.slice(8, 10)}`;

/** 城市数据的“当月”：账本标签最新月、高德快照最新月、信号最新月 */
async function cityMonths(db: Db, cityId: number) {
  const [lp] = await db.execute<{ m: string | null }>(sql`select to_char(period_end, 'YYYY-MM') as m from ledger_period where city_id = ${cityId}`).then((r) => r.rows);
  const [sm] = await db.select({ first: sql<string>`min(${storeMonth.month})` }).from(storeMonth)
    .innerJoin(store, eq(store.id, storeMonth.storeId)).where(eq(store.cityId, cityId));
  // 新店按月度更新算：账本匹配时补进库的店也会有当月快照，不能拿快照的最新月当“本月采集”
  const [mu] = await db.select({ m: max(monthUpdate.month) }).from(monthUpdate).where(eq(monthUpdate.cityId, cityId));
  const [sg] = await db.select({ m: max(signal.month) }).from(signal).innerJoin(customer, eq(customer.id, signal.customerId)).where(eq(customer.cityId, cityId));
  return { tag: lp?.m ?? null, amap: mu?.m ?? null, amapFirst: sm?.first ?? null, signal: sg?.m ?? null };
}

/**
 * 一位销售某周的候选卡（按泳道顺序，① ② ③ 不截断，④ ⑤ 补到名额为止）。只取单店。
 * at：按哪个时刻的片区算（本周按此刻，下周草稿按下周一）。
 */
export async function candidates(db: Db, cityId: number, spId: number, monday: string, at: Date, cap: number) {
  const mon = monFrom(monday);
  const ds = (await db.select({ d: districtOwner.districtId }).from(districtOwner)
    .where(and(eq(districtOwner.salespersonId, spId), openAt(districtOwner.validFrom, districtOwner.validTo, at)))).map((x) => x.d);
  if (!ds.length) return { items: [] as Cand[], poolN: 0 };
  const months = await cityMonths(db, cityId);
  const stores = await db.select().from(store).where(and(eq(store.cityId, cityId), inArray(store.districtId, ds), inArray(store.status, LIVE), eq(store.scale, AUTO_SCALE)));
  const sid = stores.map((s) => s.id).concat(-1);
  const byId = new Map(stores.map((s) => [s.id, s]));
  const coop = new Map(months.tag ? (await db.select({ s: storeTagMonth.storeId, v: storeTagMonth.value }).from(storeTagMonth)
    .where(and(inArray(storeTagMonth.storeId, sid), eq(storeTagMonth.month, months.tag), eq(storeTagMonth.tagKey, "coop")))).map((t) => [t.s, t.v as string]) : []);
  // 每家店最近一次的高德快照（电话、照片、暂停营业）
  const snap = new Map((await db.selectDistinctOn([storeMonth.storeId]).from(storeMonth).where(inArray(storeMonth.storeId, sid))
    .orderBy(storeMonth.storeId, desc(storeMonth.month))).map((x) => [x.storeId, x]));
  const isCoop = (id: number) => ACTIVE_COOP.includes(coop.get(id) ?? "");
  const paused = (id: number) => !!snap.get(id)?.paused;
  // 冷却：到期日在本周一以后、没撤销的
  const cool = new Set((await db.select({ s: cooldown.storeId }).from(cooldown)
    .where(and(inArray(cooldown.storeId, sid), gte(cooldown.until, monday), isNull(cooldown.revokedAt)))).map((x) => x.s));
  const skipped = new Set((await db.select({ s: skip.storeId }).from(skip).where(and(inArray(skip.storeId, sid), eq(skip.weekMonday, monday)))).map((x) => x.s));
  // 最近一次有效拜访：①、② 拜访后隔多久再派见 FOLLOW
  const lastVisit = new Map((await db.select({ s: checkin.storeId, t: max(checkin.deviceTime) }).from(checkin)
    .where(and(inArray(checkin.storeId, sid), validCheck, lt(checkin.deviceTime, mon))).groupBy(checkin.storeId)).map((x) => [x.s, x.t!]));
  const visitedWithin = (id: number, days: number) => { const t = lastVisit.get(id); return !!t && mon.getTime() - t.getTime() < days * DAY; };

  const items: Cand[] = [], used = new Set<number>();
  const push = (c: Cand) => { if (used.has(c.storeId) || skipped.has(c.storeId)) return; used.add(c.storeId); items.push(c); };

  // 约了下次：约定日落在本周的，排在约定日最前；有意向没填日期的默认 FOLLOW.meetAgain 天后
  const follows = await db.select({ s: checkin.storeId, d: checkin.promisedDate, r: checkin.result, t: checkin.deviceTime }).from(checkin)
    .where(and(inArray(checkin.storeId, sid), validCheck, inArray(checkin.result, ["follow", "meet_yes"]), gte(checkin.deviceTime, new Date(mon.getTime() - FOLLOW_LOOKBACK_DAYS * DAY)), lt(checkin.deviceTime, mon)))
    .orderBy(desc(checkin.deviceTime));
  const seenF = new Set<number>();
  for (const f of follows) {
    if (seenF.has(f.s)) continue; seenF.add(f.s);
    if ((lastVisit.get(f.s)?.getTime() ?? 0) > f.t.getTime()) continue; // 之后又去过
    const due = f.d ?? ymd(new Date(f.t.getTime() + FOLLOW.meetAgain * DAY));
    const d = Math.floor((monFrom(due).getTime() - mon.getTime()) / DAY);
    if (d < 0 || d > 6 || !byId.has(f.s)) continue;
    const lane = coop.get(f.s) === "coop_brand" ? "3" : isCoop(f.s) ? "2" : "5";
    push({ storeId: f.s, lane, day: d, reason: f.d ? `约了下次 ${mdTxt(f.d)}` : `上次有意向，${mdTxt(due)} 再去` });
  }

  // ① ②：账本信号挂到门店上。曾经合作的店、没有门店的客户不进计划，只给运营看
  if (months.signal) {
    const sigs = await db.select({ s: signal, c: customer, cs: customerStore }).from(signal)
      .innerJoin(customer, eq(customer.id, signal.customerId))
      .leftJoin(customerStore, and(eq(customerStore.customerId, customer.id), isNull(customerStore.validTo)))
      .where(and(eq(customer.cityId, cityId), eq(signal.month, months.signal)));
    const amt = new Map((await db.select({ c: customerMonth.customerId, a: sql<number>`avg(${customerMonth.milkAmt} + ${customerMonth.coffeeAmt} + ${customerMonth.auxAmt} + ${customerMonth.otherAmt})::float` })
      .from(customerMonth).where(inArray(customerMonth.customerId, sigs.map((x) => x.c.id).concat(-1))).groupBy(customerMonth.customerId)).map((x) => [x.c, x.a]));
    const grp = (x: (typeof sigs)[number]) => x.s.kind === "断档" ? (((x.s.value as { gap?: number })?.gap ?? 0) <= FRESH_GAP_DAYS ? 0 : 2) : 1; // 刚断档 → 用量下滑 → 久断档
    const mine = (x: (typeof sigs)[number]) => !!x.cs?.storeId && byId.has(x.cs.storeId);
    const l1 = sigs.filter((x) => (x.s.kind === "断档" || x.s.kind === "用量下滑") && mine(x) && coop.get(x.cs!.storeId!) !== "past_coop")
      .sort((a, b) => grp(a) - grp(b) || (amt.get(b.c.id) ?? 0) - (amt.get(a.c.id) ?? 0));
    for (const x of l1) if (!visitedWithin(x.cs!.storeId!, FOLLOW.supplyRevisit)) push({ storeId: x.cs!.storeId!, lane: "1", reason: x.s.reason ?? x.s.kind });
    const in1 = new Set(l1.map((x) => x.cs!.storeId!));
    for (const x of sigs.filter((x) => x.s.kind === "增强" && mine(x) && !in1.has(x.cs!.storeId!) && coop.get(x.cs!.storeId!) !== "past_coop")) {
      if (!visitedWithin(x.cs!.storeId!, FOLLOW.boostRevisit) && !paused(x.cs!.storeId!)) push({ storeId: x.cs!.storeId!, lane: "2", reason: x.s.reason ?? "增强" });
    }
  }

  const free = (id: number) => !cool.has(id) && !paused(id) && byId.get(id)!.status === "在营";
  // ③ 同品牌扩店：品牌组里有已合作的店
  const brand = await db.select({ s: storeBrand.storeId, g: storeBrand.brandGroupId }).from(storeBrand).where(isNull(storeBrand.validTo));
  const gOf = new Map(brand.map((b) => [b.s, b.g]));
  const coopAll = months.tag ? await db.select({ s: storeTagMonth.storeId, name: store.name, v: storeTagMonth.value }).from(storeTagMonth)
    .innerJoin(store, eq(store.id, storeTagMonth.storeId))
    .where(and(eq(store.cityId, cityId), eq(storeTagMonth.month, months.tag), eq(storeTagMonth.tagKey, "coop"))) : [];
  const coopByGroup = new Map<number, string>();
  for (const c of coopAll) if (ACTIVE_COOP.includes(c.v as string)) { const g = gOf.get(c.s); if (g && !coopByGroup.has(g)) coopByGroup.set(g, c.name); }
  for (const s of stores) {
    if (coop.get(s.id) !== "coop_brand" || !free(s.id)) continue;
    const co = coopByGroup.get(gOf.get(s.id) ?? -1);
    push({ storeId: s.id, lane: "3", reason: co ? `同品牌「${co}」已合作` : "同品牌已合作" });
  }
  const notCoop = (id: number) => !coop.get(id) || coop.get(id) === "not_coop";
  const rest = () => Math.max(0, cap - items.length);
  // ④ 新店抢先：高德新出现的未合作咖啡店，排 NEW_STORE_MONTHS 个月，之后按 ⑤ 的条件走；第一次采集的月份不算新店
  if (months.amap && months.amapFirst && months.amap > months.amapFirst) {
    let from = months.amap; for (let i = 1; i < NEW_STORE_MONTHS; i++) from = prevMonth(from);
    const recent = (m: string | null) => !!m && m > months.amapFirst! && m >= from && m <= months.amap!;
    const xs = stores.filter((s) => recent(s.firstSeenMonth) && s.bizType === "coffee" && notCoop(s.id) && free(s.id) && !used.has(s.id))
      .sort((a, b) => (b.firstSeenMonth ?? "").localeCompare(a.firstSeenMonth ?? "") || a.id - b.id);
    for (const s of xs.slice(0, rest())) push({ storeId: s.id, lane: "4", reason: `${+s.firstSeenMonth!.slice(5)} 月高德新出现的咖啡店` });
  }
  // ⑤ 相似画像拓新：未合作咖啡店、有公开电话；信息完整的排前
  const info = (id: number) => { const x = snap.get(id); return x ? (x.photoCount > 0 && !!x.hours ? 1 : 0) : 0; };
  const pool = stores.filter((s) => s.bizType === "coffee" && notCoop(s.id) && free(s.id) && !!snap.get(s.id)?.tel && !used.has(s.id) && !skipped.has(s.id))
    .sort((a, b) => info(b.id) - info(a.id) || (snap.get(b.id)?.photoCount ?? 0) - (snap.get(a.id)?.photoCount ?? 0) || a.id - b.id);
  for (const s of pool.slice(0, rest())) {
    const n = snap.get(s.id)?.photoCount ?? 0;
    push({ storeId: s.id, lane: "5", reason: `未合作 · 有公开电话${info(s.id) ? ` · 信息完整（照片 ${n} 张）` : ""}` });
  }
  return { items, poolN: pool.length };
}

/**
 * 分天：约定日的卡先放在约定那天；其余按顺序依次填满每天的名额（from 以前的日子不排），
 * 超出的落在最后一个有名额的日子。返回每张卡的 0–6。
 */
export function assignDays(items: { day?: number | null; fixed?: boolean }[], quota: number[], from = 0) {
  const cap = quota.map((n, d) => (d < from ? 0 : n));
  for (const it of items) if (it.fixed && it.day != null) cap[it.day] = (cap[it.day] ?? 0) - 1;
  const last = Math.max(from, cap.reduce((l, n, d) => (quota[d]! > 0 && d >= from ? d : l), -1));
  let d = from, n = 0;
  return items.map((it) => {
    if (it.fixed && it.day != null) return it.day;
    while (d < 7 && n >= Math.max(0, cap[d]!)) { d++; n = 0; }
    n++;
    return d < 7 ? d : last;
  });
}

export async function quotaOf(db: Db, spId: number, monday: string) {
  const [q] = await db.select().from(quota).where(and(eq(quota.salespersonId, spId), eq(quota.weekMonday, monday)));
  if (q) return [q.d1, q.d2, q.d3, q.d4, q.d5, q.d6, q.d7];
  return [...(await getSetting<number[]>(db, "day_quota")).value];
}

/** 周日结算：没跑的 ① ② 进下周、③ ④ ⑤ 与手动卡回候选池。幂等 */
async function settle(db: Db, spId: number, monday: string, now: Date) {
  const [p] = await db.select().from(plan).where(and(eq(plan.salespersonId, spId), eq(plan.weekMonday, monday)));
  if (!p) return [];
  if (p.status === "草稿") await db.update(plan).set({ status: "已发布", publishedAt: mon0(monday) }).where(eq(plan.id, p.id)); // 往周的草稿到点就算发布了
  const mon = monFrom(monday), end = new Date(mon.getTime() + 7 * DAY);
  const its = await db.select().from(planItem).where(and(eq(planItem.planId, p.id), eq(planItem.status, "待拜访")));
  if (!its.length) return [];
  const done = new Set((await db.select({ s: checkin.storeId }).from(checkin)
    .where(and(inArray(checkin.storeId, its.map((i) => i.storeId)), validCheck, gte(checkin.deviceTime, mon), lt(checkin.deviceTime, end)))).map((x) => x.s));
  const left = its.filter((i) => !done.has(i.storeId));
  // 进下周只留单店：规则改之前排进来的多店 ① ② 回候选池，要跑由运营手动加
  const single = new Set((await db.select({ id: store.id }).from(store).where(and(inArray(store.id, left.map((i) => i.storeId).concat(-1)), eq(store.scale, AUTO_SCALE)))).map((x) => x.id));
  const carry = (i: (typeof left)[number]) => (i.lane === "1" || i.lane === "2") && single.has(i.storeId);
  for (const i of its.filter((i) => done.has(i.storeId))) await db.update(planItem).set({ status: "已打卡" }).where(eq(planItem.id, i.id));
  for (const i of left) {
    await db.update(planItem).set({ status: "未完成", settleResult: carry(i) ? "进下周" : "回候选池", settledAt: now }).where(eq(planItem.id, i.id));
  }
  return left.filter(carry);
}

/** 同一个人的计划同一时刻只有一处在生成、结算（要在事务里调） */
export const lockSp = (db: Db, spId: number) => db.execute(sql`select pg_advisory_xact_lock(91000, ${spId}::int)`);

const mon0 = (s: string) => monFrom(s);
const carriedReason = (r: string | null) => r?.startsWith("上周没跑") ? r : `上周没跑 · ${r ?? ""}`;

/**
 * 懒判断的入口：取某人某周的计划，到点该做的事在这里补做。
 * - 本周：先结算上周；没有计划就生成并发布；草稿到周一就发布；上周进下周的 ① ② 补进来排前。
 * - 下周：到 DRAFT_OPEN_DAY 起生成草稿（运营在下周一之前可改）。
 * - 往周：只读。
 * 返回计划行（没有就是 null：下周还没到生成日、或往周没有计划）。
 */
export async function ensurePlan(db: Db, cityId: number, spId: number, monday: string, now = new Date()) {
  await lockSp(db, spId);
  const cur = mondayAt(now), mon = monFrom(monday);
  const isCur = mon.getTime() === cur.getTime(), isNext = mon.getTime() === cur.getTime() + 7 * DAY;
  if (!isCur && !isNext) return (await db.select().from(plan).where(and(eq(plan.salespersonId, spId), eq(plan.weekMonday, monday))))[0] ?? null;
  if (isNext && now < draftOpensAt(cur)) return null;

  let carried: (typeof planItem.$inferSelect)[] = [];
  if (isCur) carried = await settle(db, spId, ymd(new Date(cur.getTime() - 7 * DAY)), now);
  let [p] = await db.select().from(plan).where(and(eq(plan.salespersonId, spId), eq(plan.weekMonday, monday)));
  if (!p) {
    const q = await quotaOf(db, spId, monday);
    const from = isCur ? isoWeekday(now) - 1 : 0;
    const cap = q.slice(from).reduce((a, b) => a + b, 0);
    const got = await candidates(db, cityId, spId, monday, isCur ? now : mon, Math.max(0, cap - carried.length));
    // 上周没跑的 ① ② 必进本周并排前
    const cset = new Set(carried.map((c) => c.storeId));
    const items: Cand[] = carried.map((c): Cand => ({ storeId: c.storeId, lane: c.lane, reason: carriedReason(c.reason), carriedFromItemId: c.id }))
      .concat(got.items.filter((c) => !cset.has(c.storeId)));
    carried = [];
    const ins = await db.insert(plan).values({ salespersonId: spId, weekMonday: monday, status: isCur ? "已发布" : "草稿", publishedAt: isCur ? now : null })
      .onConflictDoNothing().returning();
    if (!ins.length) return (await db.select().from(plan).where(and(eq(plan.salespersonId, spId), eq(plan.weekMonday, monday))))[0]!;
    p = ins[0]!;
    const fixed = items.map((c) => ({ day: c.day ?? null, fixed: c.day != null && c.day >= from }));
    const days = assignDays(fixed, q, from);
    if (items.length) await db.insert(planItem).values(items.map((c, i) => ({ planId: p!.id, storeId: c.storeId, lane: c.lane, reason: c.reason, weekday: days[i]! + 1, seq: i,
      carriedFromItemId: c.carriedFromItemId ?? null })));
  } else if (isCur && p.status === "草稿") {
    [p] = await db.update(plan).set({ status: "已发布", publishedAt: cur }).where(eq(plan.id, p.id)).returning();
  }
  if (carried.length) {
    // 上周没跑的 ① ② 必进本周并排前；已在本周计划里的不重复
    const have = new Set((await db.select({ s: planItem.storeId }).from(planItem).where(and(eq(planItem.planId, p!.id), ne(planItem.status, "失效")))).map((x) => x.s));
    const add = carried.filter((c) => !have.has(c.storeId));
    if (add.length) {
      const today = isoWeekday(now);
      await db.update(planItem).set({ seq: sql`${planItem.seq} + ${add.length}` }).where(eq(planItem.planId, p!.id));
      await db.insert(planItem).values(add.map((c, i) => ({ planId: p!.id, storeId: c.storeId, lane: c.lane, reason: carriedReason(c.reason),
        weekday: today, seq: i, carriedFromItemId: c.id })));
    }
  }
  return p!;
}

/** 片区里还能补进来的下一张（加名额、补卡用）：按泳道顺序取第一张不在计划里、没跳过的 */
export async function nextCandidate(db: Db, cityId: number, spId: number, monday: string, at: Date, exclude: Set<number>) {
  const { items } = await candidates(db, cityId, spId, monday, at, 10_000);
  return items.find((c) => !exclude.has(c.storeId)) ?? null;
}

export async function brandNames(db: Db, ids: number[]) {
  return db.select({ s: storeBrand.storeId, name: brandGroup.name }).from(storeBrand).innerJoin(brandGroup, eq(brandGroup.id, storeBrand.brandGroupId))
    .where(and(inArray(storeBrand.storeId, ids.concat(-1)), isNull(storeBrand.validTo)));
}

/**
 * 只给运营看的信号（本周计划页里单列一块）：没有门店的客户（个人、找不到点位、还没判定）、
 * 曾经合作的店（久未下单）、非单店（本地多店和中央厨房运营可以手动加）。这些不自动进任何人的计划。
 */
export async function opsSignals(db: Db, cityId: number): Promise<OpsSignal[]> {
  const months = await cityMonths(db, cityId);
  if (!months.signal) return [];
  const sigs = await db.select({ s: signal, c: customer, cs: customerStore, st: store }).from(signal)
    .innerJoin(customer, eq(customer.id, signal.customerId))
    .leftJoin(customerStore, and(eq(customerStore.customerId, customer.id), isNull(customerStore.validTo)))
    .leftJoin(store, eq(store.id, customerStore.storeId))
    .where(and(eq(customer.cityId, cityId), eq(signal.month, months.signal)));
  const past = new Set(months.tag ? (await db.select({ s: storeTagMonth.storeId }).from(storeTagMonth)
    .where(and(inArray(storeTagMonth.storeId, sigs.map((x) => x.st?.id ?? -1).concat(-1)), eq(storeTagMonth.month, months.tag), eq(storeTagMonth.tagKey, "coop"), sql`${storeTagMonth.value} = '"past_coop"'::jsonb`)))
    .map((x) => x.s) : []);
  const out: OpsSignal[] = [];
  for (const x of sigs) {
    const why = !x.cs ? "还没对上门店（去对应关系里判定）" : x.cs.verdict === "个人" ? "个人客户，没有门店"
      : x.cs.verdict === "找不到" ? "找不到门店点位" : x.st && past.has(x.st.id) ? "曾经合作（久未下单），不再派"
      : x.st && x.st.scale === "全国连锁" ? "全国连锁，不排计划"
      : x.st && x.st.scale !== AUTO_SCALE ? `${x.st.scale}，系统不自动排；要跑请手动加到计划里` : null;
    if (why) out.push({ customer: x.c.canonicalName, kind: x.s.kind, reason: x.s.reason ?? "", store: x.st?.name ?? null, why });
  }
  const order = ["断档", "用量下滑", "增强"];
  return out.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}

/**
 * 原来未分配的区县立即交给某人：把这个区县的 ① ② 排进他本周计划的今天，来源“交接”。返回张数
 */
export async function pullDistrict(db: Db, cityId: number, spId: number, districtId: number, handoverId: number, userId: number, now = new Date()) {
  const monday = ymd(mondayAt(now));
  const p = await ensurePlan(db, cityId, spId, monday, now);
  if (!p) return 0;
  const have = new Set((await db.select({ s: planItem.storeId }).from(planItem).where(and(eq(planItem.planId, p.id), ne(planItem.status, "失效")))).map((x) => x.s));
  const { items } = await candidates(db, cityId, spId, monday, now, 0);
  const inD = new Set((await db.select({ id: store.id }).from(store).where(and(eq(store.districtId, districtId), inArray(store.id, items.map((c) => c.storeId).concat(-1))))).map((x) => x.id));
  const add = items.filter((c) => (c.lane === "1" || c.lane === "2") && inD.has(c.storeId) && !have.has(c.storeId));
  if (!add.length) return 0;
  const [{ m }] = await db.select({ m: sql<number>`coalesce(max(${planItem.seq}), 0)::int` }).from(planItem).where(eq(planItem.planId, p.id)) as [{ m: number }];
  await db.insert(planItem).values(add.map((c, i) => ({ planId: p.id, storeId: c.storeId, lane: c.lane, reason: c.reason, weekday: isoWeekday(now), seq: m + 1 + i,
    source: "交接", handoverId, createdBy: userId })));
  return add.length;
}
