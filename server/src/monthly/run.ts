// 月度更新落库：比对结果写进门店库与变更清单，待确认项的确认 / 驳回 / 撤销，新客户对门店。
import { and, asc, desc, eq, gte, inArray, isNull, ne, notExists, sql } from "drizzle-orm";
import { HttpError } from "../app.ts";
import type { Actor } from "../access/policy.ts";
import type { Db } from "../db/client.ts";
import {
  brandGroup, change, checkin, city, cooldown, customer, customerMerge, customerStore, district, ledgerLine, monthUpdate, plan, planItem, signal, signing, store,
  storeBrand, storeMonth, storePoi,
} from "../db/schema/index.ts";
import { nextCodes } from "../domain/codes.ts";
import { brandKey, CHAIN, lngLat, sameBrand } from "../domain/storeRules.ts";
import { mondayAt, ymd } from "../domain/week.ts";
import { refreshLedgerTags } from "../ledger/tags.ts";
import { type Change, compare, type OldStore, type Snap, snapOf } from "./compare.ts";
import type { AmapPoi } from "../domain/storeRules.ts";

export type Steps = Record<string, { status: string; at?: string; [k: string]: unknown }>;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const today = () => ymd(new Date());

export async function setStep(db: Db, muId: number, key: string, v: Steps[string]) {
  await db.update(monthUpdate).set({ steps: sql`${monthUpdate.steps} || ${JSON.stringify({ [key]: { ...v, at: new Date().toISOString() } })}::jsonb` }).where(eq(monthUpdate.id, muId));
}

/** 库里这座城还在管的店，带最近一次快照、是否已合作、是否有历史 */
export async function loadOld(db: Db, cityId: number, month?: string): Promise<OldStore[]> {
  const ss = await db.select({ s: store, poi: storePoi.poiId }).from(store)
    .leftJoin(storePoi, and(eq(storePoi.storeId, store.id), isNull(storePoi.validTo)))
    .where(and(eq(store.cityId, cityId), inArray(store.status, ["在营", "疑似关店"]), isNull(store.outsideCity))); // 外地店不在本城采集范围，不比对
  const ids = ss.map((x) => x.s.id).concat(-1);
  const snaps = new Map((await db.selectDistinctOn([storeMonth.storeId]).from(storeMonth).where(inArray(storeMonth.storeId, ids))
    .orderBy(storeMonth.storeId, desc(storeMonth.month))).map((x) => [x.storeId, x]));
  const linked = new Set((await db.selectDistinct({ s: customerStore.storeId }).from(customerStore)
    .where(and(inArray(customerStore.storeId, ids), isNull(customerStore.validTo)))).map((x) => x.s));
  const visited = new Set((await db.selectDistinct({ s: checkin.storeId }).from(checkin).where(inArray(checkin.storeId, ids))).map((x) => x.s));
  const suspectRows = await db.select({ s: change.storeId, m: monthUpdate.month, before: change.before })
    .from(change).innerJoin(monthUpdate, eq(monthUpdate.id, change.monthUpdateId))
    .where(and(eq(monthUpdate.cityId, cityId), eq(change.kind, "疑似关店"), inArray(change.storeId, ids)))
    .orderBy(asc(change.id));
  const suspect = new Set<number>();
  const byStore = new Map<number, { m: string; before: unknown }[]>();
  for (const r of suspectRows) {
    if (r.s == null) continue;
    if (month && r.m === month) suspect.add(r.s);
    const list = byStore.get(r.s);
    if (list) list.push({ m: r.m, before: r.before });
    else byStore.set(r.s, [{ m: r.m, before: r.before }]);
  }
  const missed = new Map<number, number>();
  for (const [sid, rows] of byStore) {
    let start = 0;
    for (let i = 0; i < rows.length; i++) {
      const b = rows[i]!.before as { status?: unknown } | null;
      if (!b || b.status === "在营") start = i;
    }
    const ms = new Set<string>();
    for (let i = start; i < rows.length; i++) {
      const m = rows[i]!.m;
      if (!month || m !== month) ms.add(m);
    }
    missed.set(sid, ms.size);
  }
  return ss.map(({ s, poi }) => {
    const m = snaps.get(s.id);
    return {
      id: s.id, poiId: poi, name: s.name, brandKey: s.brandKey, lng: s.lng, lat: s.lat, status: s.status, source: s.source,
      suspectThisMonth: suspect.has(s.id), missedMonths: missed.get(s.id) ?? 0,
      coop: linked.has(s.id), history: linked.has(s.id) || visited.has(s.id),
      tel: m?.tel ?? null, hours: m?.hours ?? null, address: s.address, typecode: m?.typecode ?? null, paused: !!m?.paused,
    };
  });
}

async function writeSnap(db: Db, storeId: number, month: string, snap: Snap) {
  const v = { name: snap.name, tel: snap.tel, hours: snap.hours, typecode: snap.typecode, rating: snap.rating, cost: snap.cost, photoCount: snap.photoCount, paused: snap.paused, collectedOn: today() };
  await db.insert(storeMonth).values({ storeId, month, ...v }).onConflictDoUpdate({ target: [storeMonth.storeId, storeMonth.month], set: v });
}
/** 本周、下周还没跑的卡失效（门店下线时） */
async function dropCards(db: Db, storeId: number, why: string) {
  const cur = ymd(mondayAt(new Date()));
  const its = await db.select({ id: planItem.id }).from(planItem).innerJoin(plan, eq(plan.id, planItem.planId))
    .where(and(eq(planItem.storeId, storeId), eq(planItem.status, "待拜访"), gte(plan.weekMonday, cur)));
  if (its.length) await db.update(planItem).set({ status: "失效", invalidReason: why }).where(inArray(planItem.id, its.map((x) => x.id)));
}
async function rename(db: Db, storeId: number, name: string) {
  await db.update(store).set({ name, brandKey: brandKey(name) }).where(eq(store.id, storeId));
  await db.update(cooldown).set({ revokedAt: new Date() }).where(and(eq(cooldown.storeId, storeId), isNull(cooldown.revokedAt))); // 换了一家店：冷却清零
  await db.update(storeBrand).set({ validTo: new Date() }).where(and(eq(storeBrand.storeId, storeId), isNull(storeBrand.validTo)));
}
async function mergePoi(db: Db, storeId: number, poi: AmapPoi, month: string) {
  await db.update(storePoi).set({ validTo: today() }).where(and(eq(storePoi.storeId, storeId), isNull(storePoi.validTo)));
  await db.update(storePoi).set({ validTo: today() }).where(and(eq(storePoi.poiId, poi.id), isNull(storePoi.validTo)));
  await db.insert(storePoi).values({ storeId, poiId: poi.id, validFrom: today() });
  const [lng, lat] = lngLat(poi);
  await db.update(store).set({ status: "在营", lastSeenMonth: month, lng, lat, source: "amap" }).where(eq(store.id, storeId));
  await writeSnap(db, storeId, month, snapOf(poi));
}
/** 已合作的店消失：账本仍决定保供，给对上的客户记一条流失线索 */
async function lossSignal(db: Db, storeId: number, month: string, reason: string) {
  const cs = await db.select({ c: customerStore.customerId }).from(customerStore).where(and(eq(customerStore.storeId, storeId), isNull(customerStore.validTo)));
  if (cs.length) await db.insert(signal).values(cs.map((x) => ({ customerId: x.c, month, kind: "流失线索", reason })));
}
async function offline(db: Db, storeId: number, reason: "连续搜不到" | "销售报关店") {
  await db.update(store).set({ status: "下线", offlineReason: reason, offlineAt: new Date() }).where(eq(store.id, storeId));
  await dropCards(db, storeId, "门店下线");
}

/** 新店入库：自有编号、POI、快照；规模按店名和同品牌；能对上的品牌组就挂上 */
export async function insertStore(db: Db, cityId: number, cityCode: string, poi: AmapPoi, biz: string, month: string, outsideCity: string | null = null) {
  const [d] = await db.select({ id: district.id }).from(district).where(eq(district.adcode, String(poi.adcode ?? "")));
  const bk = brandKey(poi.name), chain = CHAIN.test(poi.name);
  const [lng, lat] = lngLat(poi);
  const same = chain ? [] : await db.select({ id: store.id, bk: store.brandKey }).from(store).where(and(eq(store.cityId, cityId), sql`left(${store.brandKey}, 3) = left(${bk}, 3)`));
  const multi = same.some((s) => s.bk && sameBrand(s.bk, bk));
  const [code] = await nextCodes(db, "store", 1, cityCode);
  const [s] = await db.insert(store).values({
    code: code!, cityId, districtId: outsideCity ? null : d?.id ?? null, outsideCity, name: poi.name, brandKey: bk, bizType: biz, address: str(poi.address), lng, lat,
    source: "amap", status: "在营", firstSeenMonth: month, lastSeenMonth: month, scale: chain ? "全国连锁" : multi ? "本地多店" : "单店",
  }).returning();
  await db.insert(storePoi).values({ storeId: s!.id, poiId: poi.id, validFrom: today() });
  await writeSnap(db, s!.id, month, snapOf(poi));
  if (!chain) {
    const gs = await db.select().from(brandGroup).where(and(eq(brandGroup.cityId, cityId), sql`left(${brandGroup.brandKey}, 3) = left(${bk}, 3)`));
    const g = gs.find((x) => x.brandKey && sameBrand(x.brandKey, bk));
    if (g) await db.insert(storeBrand).values({ storeId: s!.id, brandGroupId: g.id, source: "auto" });
  }
  return s!;
}

const snapAfter = (s: Snap, p: AmapPoi) => ({ ...s, poiId: p.id, address: str(p.address), location: p.location });

/**
 * 第 4 步：比对并落库。全部自动生效：换招牌·已合作、下线·已合作、疑似换 ID·有历史也不再待确认；
 * 已合作门店自动下线时照旧给对上的客户记流失线索。返回按类型计数
 */
export async function applyCompare(db: Db, muId: number, cityId: number, month: string, pois: AmapPoi[], kwIds: Set<string>, complete: boolean) {
  const [c] = await db.select().from(city).where(eq(city.id, cityId));
  const old = await loadOld(db, cityId, month);
  const changes = compare(old, pois, kwIds, complete);
  const byId = new Map(old.map((s) => [s.id, s]));
  const counts: Record<string, number> = {};
  const rec = async (x: { kind: string; storeId?: number | null; before?: unknown; after?: unknown; confirm?: boolean }) => {
    counts[x.kind] = (counts[x.kind] ?? 0) + 1;
    await db.insert(change).values({ monthUpdateId: muId, kind: x.kind, storeId: x.storeId ?? null, before: x.before ?? null, after: x.after ?? null, confirmStatus: x.confirm ? "待确认" : "无需" });
  };
  // 同月重跑：先清掉这次更新里还没处理过的旧记录（自动生效的已经落库，重跑会再算出“照常”）
  await db.delete(change).where(and(eq(change.monthUpdateId, muId), ne(change.kind, "新客户"), eq(change.confirmStatus, "待确认")));
  for (const ch of changes as Change[]) {
    const s = "storeId" in ch ? byId.get(ch.storeId) : undefined;
    const before = s ? { name: s.name, status: s.status, tel: s.tel, hours: s.hours, address: s.address, poiId: s.poiId } : null;
    switch (ch.kind) {
      case "照常":
        await writeSnap(db, ch.storeId, month, ch.snap);
        await db.update(store).set({ lastSeenMonth: month }).where(eq(store.id, ch.storeId));
        counts.照常 = (counts.照常 ?? 0) + 1;
        break;
      case "信息变化": case "暂停营业": case "重新出现":
        await writeSnap(db, ch.storeId, month, ch.snap);
        await db.update(store).set({ lastSeenMonth: month, ...(ch.kind === "重新出现" ? { status: "在营" } : {}),
          ...(ch.kind === "信息变化" && ch.fields.店名 ? { name: ch.poi.name } : {}), ...(ch.kind === "信息变化" && ch.fields.地址 ? { address: str(ch.poi.address) } : {}) })
          .where(eq(store.id, ch.storeId));
        await rec({ kind: ch.kind, storeId: ch.storeId, before, after: ch.kind === "信息变化" ? { fields: ch.fields } : snapAfter(ch.snap, ch.poi) });
        break;
      case "换招牌":
        await writeSnap(db, ch.storeId, month, ch.snap);
        await db.update(store).set({ lastSeenMonth: month }).where(eq(store.id, ch.storeId));
        await rename(db, ch.storeId, ch.to);
        await rec({ kind: "换招牌", storeId: ch.storeId, before, after: { name: ch.to, coop: ch.confirm } });
        break;
      case "疑似关店":
        await db.update(store).set({ status: "疑似关店" }).where(eq(store.id, ch.storeId));
        await rec({ kind: "疑似关店", storeId: ch.storeId, before });
        break;
      case "下线":
        await offline(db, ch.storeId, "连续搜不到");
        if (ch.confirm) await lossSignal(db, ch.storeId, month, "高德连续搜不到这家店，自动下线");
        await rec({ kind: "下线", storeId: ch.storeId, before, after: { coop: ch.confirm } });
        break;
      case "疑似换ID":
        await mergePoi(db, ch.storeId, ch.poi, month);
        await rec({ kind: "疑似换ID", storeId: ch.storeId, before, after: { ...snapAfter(ch.snap, ch.poi), name: ch.poi.name, meters: ch.meters, poi: ch.poi, history: ch.confirm } });
        break;
      case "新店": {
        const n = await insertStore(db, cityId, c!.code, ch.poi, ch.biz, month);
        await rec({ kind: "新店", storeId: n.id, after: { name: n.name, biz: ch.biz } });
        break;
      }
    }
  }
  return counts;
}

/** 待确认项：确认 / 驳回（运营确认后才动历史） */
export async function decide(db: Db, ch: typeof change.$inferSelect, ok: boolean, a: Actor, body: { store?: string; verdict?: string }) {
  const [locked] = await db.select().from(change).where(eq(change.id, ch.id)).for("update");
  if (!locked || locked.confirmStatus !== "待确认") throw new HttpError(409, "conflict", "这条已经处理过");
  ch = locked;
  const [mu] = await db.select().from(monthUpdate).where(eq(monthUpdate.id, ch.monthUpdateId));
  if (!mu || !a.cityIds.includes(mu.cityId)) throw new HttpError(403, "forbidden", "没有权限");
  const month = mu.month;
  const after = (ch.after ?? {}) as Record<string, unknown>;
  if (ch.kind === "换招牌" && ok) await rename(db, ch.storeId!, String(after.name));
  if (ch.kind === "下线") {
    if (ok) {
      await offline(db, ch.storeId!, "连续搜不到");
      // 已合作的店消失：账本仍决定保供，确认后给对上的客户记一条流失线索
      await lossSignal(db, ch.storeId!, month, "高德连续搜不到这家店，运营确认下线");
    }
  }
  if (ch.kind === "疑似换ID") {
    const poi = after.poi as AmapPoi;
    if (ok) await mergePoi(db, ch.storeId!, poi, month);
    else {
      // 不是同一家：旧店按搜不到处理，新 ID 当新店入库
      await db.update(store).set({ status: "疑似关店" }).where(and(eq(store.id, ch.storeId!), eq(store.status, "在营")));
      const [c] = await db.select().from(city).where(eq(city.id, mu!.cityId));
      const n = await insertStore(db, mu!.cityId, c!.code, poi, "coffee", month);
      await db.insert(change).values({ monthUpdateId: mu!.id, kind: "新店", storeId: n.id, after: { name: n.name, from: "疑似换ID 驳回" } });
    }
  }
  if (ch.kind === "新客户") {
    if (ok) await linkCustomer(db, ch, mu.cityId, a, body);
  }
  await db.update(change).set({ confirmStatus: ok ? "已确认" : "已驳回", confirmedBy: a.userId, confirmedAt: new Date(),
    ...(ch.kind === "新客户" && ok ? { after: { ...after, chosen: body } } : {}) }).where(eq(change.id, ch.id));
}

/** 新客户对上门店：运营人工判定 */
async function linkCustomer(db: Db, ch: typeof change.$inferSelect, cityId: number, a: Actor, body: { store?: string; verdict?: string }) {
  const [cu] = await db.select({ id: customer.id }).from(customer)
    .where(and(eq(customer.id, ch.customerId ?? -1), eq(customer.cityId, cityId))).for("update");
  if (!cu) throw new HttpError(400, "bad_request", "客户和门店必须属于所选城市，且门店可选");
  const verdict = body.store ? "已匹配" : body.verdict;
  if (!verdict || !["已匹配", "个人", "找不到"].includes(verdict)) throw new HttpError(409, "conflict", "要选一家门店，或判为个人 / 找不到");
  let storeId: number | null = null;
  if (body.store) {
    const [s] = await db.select().from(store).where(and(eq(store.code, body.store), eq(store.cityId, cityId), inArray(store.status, ["在营", "疑似关店"]))).for("update");
    if (!s) throw new HttpError(400, "bad_request", "客户和门店必须属于所选城市，且门店可选");
    storeId = s.id;
  }
  await linkStore(db, ch.customerId!, storeId, verdict, { by: "人工", userId: a.userId, tier: null });
  await refreshLedgerTags(db, cityId);
}

/**
 * 写客户↔门店（旧的作废）：门店转已合作；此前有 ③ ④ ⑤ 拜访的记一次“拜访后签约”。
 * 调用方负责之后刷新账本标签。
 */
async function linkStore(db: Db, customerId: number, storeId: number | null, verdict: string, o: { by: "人工" | "高档自动"; userId: number | null; tier: "高" | "中" | null }) {
  await db.update(customerStore).set({ validTo: new Date() }).where(and(eq(customerStore.customerId, customerId), isNull(customerStore.validTo)));
  await db.insert(customerStore).values({ customerId, storeId, verdict, matchTier: o.tier, judgedBy: o.by, judgedUserId: o.userId, judgedAt: new Date() });
  if (storeId) {
    const [first] = await db.select({ d: sql<string>`min(${ledgerLine.date})` }).from(ledgerLine).where(eq(ledgerLine.customerId, customerId));
    const visits = await db.select({ lane: planItem.lane, sp: checkin.salespersonId }).from(checkin).leftJoin(planItem, eq(planItem.id, checkin.planItemId))
      .where(and(eq(checkin.storeId, storeId), ne(checkin.reviewStatus, "驳回"))).orderBy(desc(checkin.deviceTime));
    const had = visits.some((v) => !v.lane || ["3", "4", "5", "m"].includes(v.lane));
    if (first?.d) await db.insert(signing).values({ customerId, storeId, firstOrderDate: first.d, ownerSpId: visits[0]?.sp ?? null, hadVisit: had }).onConflictDoNothing();
  }
}
/** 作废这个客户当前的客户↔门店和签约记录（撤销用） */
async function unlink(db: Db, customerId: number) {
  await db.update(customerStore).set({ validTo: new Date() }).where(and(eq(customerStore.customerId, customerId), isNull(customerStore.validTo)));
  await db.delete(signing).where(eq(signing.customerId, customerId));
}

/** 人工处理 ②：放入未归类。判为“找不到”，账本照算，以后不再重复提 */
export async function unclassify(db: Db, ch: typeof change.$inferSelect, a: Actor) {
  const [locked] = await db.select().from(change).where(eq(change.id, ch.id)).for("update");
  if (!locked || locked.kind !== "新客户" || locked.confirmStatus !== "待确认") throw new HttpError(409, "conflict", "这条已经处理过");
  const [mu] = await db.select().from(monthUpdate).where(eq(monthUpdate.id, locked.monthUpdateId));
  if (!mu || !a.cityIds.includes(mu.cityId)) throw new HttpError(403, "forbidden", "没有权限");
  await linkStore(db, locked.customerId!, null, "找不到", { by: "人工", userId: a.userId, tier: null });
  await db.update(change).set({ confirmStatus: "已驳回", confirmedBy: a.userId, confirmedAt: new Date(), after: { ...(locked.after as object ?? {}), unclassified: true } }).where(eq(change.id, locked.id));
  await refreshLedgerTags(db, mu.cityId);
}

/** 撤销：下线的改回在营；新客户的判定作废、回到待确认 */
export async function undo(db: Db, ch: typeof change.$inferSelect) {
  const [locked] = await db.select().from(change).where(eq(change.id, ch.id)).for("update");
  if (!locked) throw new HttpError(409, "conflict", "这条不能撤销");
  ch = locked;
  if (ch.kind === "下线" && (ch.confirmStatus === "无需" || ch.confirmStatus === "已确认")) {
    await db.update(store).set({ status: "在营", offlineReason: null, offlineAt: null }).where(eq(store.id, ch.storeId!));
    await db.update(change).set({ confirmStatus: "已驳回", confirmedAt: new Date() }).where(eq(change.id, ch.id));
    return;
  }
  // 新客户：人工对上、自动通过、放入未归类都能撤销，回到人工处理；撤销过的自动通过不再自动匹配
  const after = (ch.after ?? {}) as Record<string, unknown>;
  if (ch.kind === "新客户" && (ch.confirmStatus === "已确认" || (ch.confirmStatus === "无需" && after.auto) || (ch.confirmStatus === "已驳回" && after.unclassified))) {
    const [mu] = await db.select().from(monthUpdate).where(eq(monthUpdate.id, ch.monthUpdateId));
    const [cu] = await db.select({ id: customer.id }).from(customer)
      .where(and(eq(customer.id, ch.customerId ?? -1), eq(customer.cityId, mu!.cityId))).for("update");
    if (!cu) throw new HttpError(400, "bad_request", "客户必须属于所选城市");
    if (await merged(db, cu.id)) throw new HttpError(409, "conflict", "这个客户已经在客户采购里合并了，先在那里拆开");
    await unlink(db, cu.id);
    const rest: Record<string, unknown> = { ...after };
    for (const k of ["auto", "unclassified", "chosen", "how", "store"]) delete rest[k];
    if (after.store) rest.candidates = [after.store]; // 撤销的自动匹配留作候选，方便改选
    await db.update(change).set({ confirmStatus: "待确认", confirmedBy: null, confirmedAt: null,
      after: { ...rest, noAuto: true, why: after.auto ? "运营撤销了自动匹配" : rest.why } }).where(eq(change.id, ch.id));
    await refreshLedgerTags(db, mu!.cityId);
    return;
  }
  throw new HttpError(409, "conflict", "这条不能撤销");
}

const merged = async (db: Db, customerId: number) =>
  (await db.select({ id: customerMerge.id }).from(customerMerge).where(and(eq(customerMerge.fromCustomerId, customerId), isNull(customerMerge.undoneAt)))).length > 0;

/** 认店名用的核心名：去掉括号里的分店、公司后缀、城市名、“咖啡 / 店”和标点 */
export const coreName = (n: string) => n.replace(/[（(].*$/, "").replace(/有限公司|有限责任公司|示例|示范|市|咖啡|coffee|cafe|店/gi, "")
  .replace(/[\s·.,，、&＆\-_—()（）]/g, "").toLowerCase();
/** 二字组 Dice 相似度 */
export function dice(a: string, b: string) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const grams = (x: string) => { const g = new Map<string, number>(); for (let i = 0; i < x.length - 1; i++) g.set(x.slice(i, i + 2), (g.get(x.slice(i, i + 2)) ?? 0) + 1); return g; };
  const ga = grams(a), gb = grams(b);
  let hit = 0;
  for (const [k, n] of ga) hit += Math.min(n, gb.get(k) ?? 0);
  const tot = Math.max(1, a.length - 1) + Math.max(1, b.length - 1);
  return a.length < 2 || b.length < 2 ? (a.includes(b) || b.includes(a) ? SHORT_SCORE : 0) : (2 * hit) / tot;
}
/** 店名相似度（演示值）：不低于 FUZZY_MIN 且只有一家就自动匹配；不低于 CAND_MIN 的列给人工选；店名只有一个字时的得分 */
export const FUZZY_MIN = 0.65;
const CAND_MIN = 0.35, SHORT_SCORE = 0.45, CAND_MAX = 5;

type LibStore = { id: number; code: string; name: string; address: string; bk: string | null; district: string | null };
type Judge =
  | { auto: "位置" | "模糊"; store: LibStore; how: string; score: number }
  | { auto: null; why: string; cands: LibStore[] };
/** 一个新客户对门店库：店名一致且收货区县只有一家 = 位置对上；相似度 ≥ FUZZY_MIN 且只有一家 = 模糊匹配；其余人工 */
export function judgeCustomer(c: { canonicalName: string; shipDistrict: string | null }, lib: LibStore[], districtNames: Set<string>): Judge {
  const d = c.shipDistrict && districtNames.has(c.shipDistrict) ? c.shipDistrict : null;
  if (c.shipDistrict && !d && !/市$/.test(c.shipDistrict)) return { auto: null, why: `收货区县“${c.shipDistrict}”不在本城门店库范围`, cands: [] };
  const pool = d ? lib.filter((s) => s.district === d) : lib, where = d ?? "全城";
  const bk = brandKey(c.canonicalName), k = coreName(c.canonicalName);
  if (k.length < 2 && !bk) return { auto: null, why: "账本写法太短，认不出店名", cands: [] };
  const exact = pool.filter((s) => (s.bk && bk && sameBrand(s.bk, bk)) || (k.length >= 2 && coreName(s.name) === k));
  if (exact.length === 1) return { auto: "位置", store: exact[0]!, score: 1, how: d ? `店名一致，${d}只有这一家` : "店名一致，全城只有这一家（账本没写区县）" };
  if (exact.length > 1) return { auto: null, why: `${where}店名相同的有 ${exact.length} 家，分不出是哪一家`, cands: exact.slice(0, CAND_MAX) };
  const scored = pool.map((s) => ({ s, v: dice(k, coreName(s.name)) })).filter((x) => x.v >= CAND_MIN).sort((a, b) => b.v - a.v);
  const near = scored.filter((x) => x.v >= FUZZY_MIN);
  if (near.length === 1) return { auto: "模糊", store: near[0]!.s, score: near[0]!.v, how: `店名相近 ${Math.round(near[0]!.v * 100)}%，${where}只有这一家` };
  if (near.length > 1) return { auto: null, why: `${where}店名相近的有 ${near.length} 家，分不出是哪一家`, cands: near.slice(0, CAND_MAX).map((x) => x.s) };
  return { auto: null, why: `${where}没有店名相近的门店`, cands: scored.slice(0, CAND_MAX).map((x) => x.s) };
}

/**
 * 第 2 步：新客户自动匹配。还没判过的终端客户逐个对门店库：
 * 对上的直接写客户↔门店（自动判定）并记一条“新客户 · 无需”；对不上的出一条待确认（人工处理），写明原因。
 * 已在待确认里的也重新对一遍（后台重采后可能多了门店），运营撤销过自动匹配的不再自动。
 */
export async function findNewCustomers(db: Db, muId: number, cityId: number) {
  const r = await matchNewCustomers(db, muId, cityId);
  return r.manual;
}
export async function matchNewCustomers(db: Db, muId: number, cityId: number) {
  const out = { 位置: 0, 模糊: 0, manual: 0 };
  const notMerged = notExists(db.select({ x: sql`1` }).from(customerMerge).where(and(eq(customerMerge.fromCustomerId, customer.id), isNull(customerMerge.undoneAt))));
  const cs = await db.select({ c: customer }).from(customer)
    .leftJoin(customerStore, and(eq(customerStore.customerId, customer.id), isNull(customerStore.validTo)))
    .where(and(eq(customer.cityId, cityId), eq(customer.kind, "终端"), isNull(customerStore.id), notMerged));
  const changes = await db.select().from(change).where(and(eq(change.kind, "新客户"), inArray(change.confirmStatus, ["待确认", "已确认"]), inArray(change.customerId, cs.map((x) => x.c.id).concat(-1))));
  const pendingOf = new Map(changes.filter((x) => x.confirmStatus === "待确认").map((x) => [x.customerId!, x]));
  const done = new Set(changes.filter((x) => x.confirmStatus === "已确认").map((x) => x.customerId));
  const todo = cs.filter((x) => !done.has(x.c.id));
  if (!todo.length) return out;
  const lib: LibStore[] = await db.select({ id: store.id, code: store.code, name: store.name, address: store.address, bk: store.brandKey, district: district.name }).from(store)
    .leftJoin(district, eq(district.id, store.districtId)).where(and(eq(store.cityId, cityId), inArray(store.status, ["在营", "疑似关店"]), isNull(store.outsideCity)));
  const dNames = new Set((await db.select({ n: district.name }).from(district).where(eq(district.cityId, cityId))).map((x) => x.n));
  const since = new Date(Date.now() - 75 * 86400_000);
  const visited = new Map((await db.select({ s: checkin.storeId, r: checkin.result }).from(checkin).innerJoin(store, eq(store.id, checkin.storeId))
    .where(and(eq(store.cityId, cityId), gte(checkin.deviceTime, since), ne(checkin.reviewStatus, "驳回")))).map((x) => [x.s, x.r]));
  const view = (s: LibStore) => ({ code: s.code, name: s.name, address: s.address, district: s.district, visited: visited.has(s.id), result: visited.get(s.id) ?? null });
  for (const { c } of todo) {
    const old = pendingOf.get(c.id), oldAfter = (old?.after ?? {}) as Record<string, unknown>;
    const j = judgeCustomer(c, lib, dNames);
    if (j.auto && !oldAfter.noAuto) {
      await linkStore(db, c.id, j.store.id, "已匹配", { by: "高档自动", userId: null, tier: j.auto === "位置" ? "高" : "中" });
      const after = { customer: c.canonicalName, district: c.shipDistrict, auto: j.auto, how: j.how, store: view(j.store) };
      if (old) await db.update(change).set({ confirmStatus: "无需", after, monthUpdateId: muId }).where(eq(change.id, old.id));
      else await db.insert(change).values({ monthUpdateId: muId, kind: "新客户", customerId: c.id, after, confirmStatus: "无需" });
      out[j.auto]++;
      continue;
    }
    const why = oldAfter.noAuto ? String(oldAfter.why ?? "运营撤销了自动匹配") : j.auto ? "" : j.why;
    const cands = j.auto ? [view(j.store)] : j.cands.map(view);
    const after = { ...oldAfter, customer: c.canonicalName, district: c.shipDistrict, why, candidates: cands };
    if (old) await db.update(change).set({ after }).where(eq(change.id, old.id));
    else await db.insert(change).values({ monthUpdateId: muId, kind: "新客户", customerId: c.id, after, confirmStatus: "待确认" });
    out.manual++;
  }
  if (out.位置 || out.模糊) await refreshLedgerTags(db, cityId);
  return out;
}
