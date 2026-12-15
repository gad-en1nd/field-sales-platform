import { readFileSync } from "node:fs";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { createDb, type Db } from "../db/client.ts";
import {
  brandGroup, city, customer, customerAlias, customerPoiPending, customerStore, district, store, storeBrand, storeMonth, storePoi,
} from "../db/schema/index.ts";
import { nextCodes } from "../domain/codes.ts";
import { bizOf, brandKey, brandOf, CHAIN, isPaused, sameBrand } from "../domain/storeRules.ts";
import { refreshLedgerTags } from "../ledger/tags.ts";
import { isMain } from "../main-guard.ts";
import { dataPath, shanghaiDate } from "./util.ts";

/**
 * 匹配工具的判定入库。判定的键是“账套|客户名”（规范名），
 * 一条对一条迁到新的客户编号上：
 * - 已有门店库的城市（按客户的收货城市判断）：对上的店写进 customer_store；店不在门店库里的
 *   （类型不在泛咖啡三类，如茶业、书店、培训机构）补进门店库，业态留空；
 * - 其他城市对上的店先存在 customer_poi_pending，开城采好门店库后再挂；
 * - 个人 / 无门店、找不到不用门店，直接写进 customer_store。
 * 已经迁过的客户（有生效中的 customer_store 或待挂行）跳过，可以重跑。
 */
type Poi = { id: string; name: string; addr?: string; adname?: string; typecode?: string; x: number; y: number; score?: number };
type Decision = { status: "matched" | "point" | "person" | "none"; poi?: Poi; t: string; by?: string; x?: number; y?: number };

const STORE_CITIES: Record<string, string> = { 示例市: "SL" }; // 收货城市 → 有全城门店库的城市
const VERDICT = { matched: "已匹配", point: "放点", person: "个人", none: "找不到" } as const;
const BY: Record<string, "人工" | "高档自动" | "抽查"> = { "": "人工", 高档自动: "高档自动", 抽查: "抽查" };
const at = (t: string) => new Date(`${t.replace(" ", "T")}+08:00`); // 匹配工具记的是上海时间

export async function importMatches(db: Db, file = dataPath("match", "decisions.json"), candFile = dataPath("match", "candidates.json")) {
  const dec = JSON.parse(readFileSync(file, "utf8")) as Record<string, Decision>;
  const tier = new Map((JSON.parse(readFileSync(candFile, "utf8")) as { customers: { key: string; tier: string }[] }).customers
    .map((c) => [c.key, c.tier]));

  // 旧键 → 客户：先按“账套里出现过 + 规范名相同”，再按“账套 + 原始写法”（规范名取最近一次写法，同一天几种写法时可能取到别的）
  const cs = await db.select().from(customer);
  const als = await db.select().from(customerAlias);
  const byId = new Map(cs.map((c) => [c.id, c]));
  const byCanon = new Map<string, number>();
  for (const a of als) {
    const c = byId.get(a.customerId)!;
    byCanon.set(`${a.ledgerAccount}|${c.canonicalName}`, c.id);
  }
  const byRaw = new Map(als.map((a) => [`${a.ledgerAccount}|${a.rawName}`, a.customerId]));

  const done = new Set([
    ...(await db.select({ c: customerStore.customerId }).from(customerStore).where(isNull(customerStore.validTo))).map((r) => r.c),
    ...(await db.select({ c: customerPoiPending.customerId }).from(customerPoiPending)).map((r) => r.c),
  ]);
  const cities = await db.select().from(city);
  const out = { decisions: Object.keys(dec).length, linked: 0, newStores: 0, pending: 0, noStore: 0, skipped: 0, unknown: [] as string[] };

  await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    for (const [key, d] of Object.entries(dec)) {
      const cid = byCanon.get(key) ?? byRaw.get(key);
      if (!cid) { out.unknown.push(key); continue; }
      if (done.has(cid)) { out.skipped++; continue; }
      done.add(cid);
      const c = byId.get(cid)!;
      const base = {
        customerId: cid, matchTier: (tier.get(key) ?? null) as "高" | "中" | "低" | "无候选" | null,
        judgedBy: BY[d.by ?? ""] ?? "人工", judgedAt: at(d.t),
      };
      if (d.status === "person" || d.status === "none") {
        await tx.insert(customerStore).values({ ...base, verdict: VERDICT[d.status], storeId: null, validFrom: base.judgedAt });
        out.noStore++;
        continue;
      }
      const cityCode = STORE_CITIES[c.shipCity];
      if (!cityCode || !d.poi) {
        if (!d.poi) throw new Error(`${key}：放点的判定还没有迁移逻辑`);
        await tx.insert(customerPoiPending).values({ ...base, poiId: d.poi.id, poi: d.poi });
        out.pending++;
        continue;
      }
      // 有门店库的城市：按 POI 找门店，没有就补进来
      const p = d.poi;
      let [s] = await tx.select({ id: storePoi.storeId }).from(storePoi).where(and(eq(storePoi.poiId, p.id), isNull(storePoi.validTo)));
      if (!s) {
        const cy = cities.find((x) => x.code === cityCode)!;
        const [dist] = p.adname ? await tx.select().from(district).where(and(eq(district.cityId, cy.id), eq(district.name, p.adname))) : [];
        const day = shanghaiDate(base.judgedAt), month = day.slice(0, 7);
        const [code] = await nextCodes(t, "store", 1, cy.code);
        const [row] = await tx.insert(store).values({
          code: code!, cityId: cy.id, districtId: dist?.id ?? null, name: p.name, brandKey: brandKey(p.name),
          bizType: bizOf({ id: p.id, name: p.name, typecode: p.typecode || "000000", location: `${p.x},${p.y}` }, new Set()),
          address: p.addr ?? "", lng: p.x, lat: p.y, source: "amap", status: "在营", firstSeenMonth: month, lastSeenMonth: month,
          scale: CHAIN.test(p.name) ? "全国连锁" : "单店",
        }).returning({ id: store.id });
        await tx.insert(storePoi).values({ storeId: row!.id, poiId: p.id, validFrom: day });
        await tx.insert(storeMonth).values({
          storeId: row!.id, month, name: p.name, typecode: p.typecode ?? null, paused: isPaused(p.name), collectedOn: day,
          photoCount: 0,
        });
        if (!CHAIN.test(p.name)) await attachBrand(t, cy.id, row!.id, brandKey(p.name), p.name);
        s = row!;
        out.newStores++;
      }
      await tx.insert(customerStore).values({ ...base, verdict: "已匹配", storeId: s.id, validFrom: base.judgedAt });
      out.linked++;
    }
  });
  for (const cy of cities.filter((x) => Object.values(STORE_CITIES).includes(x.code))) await refreshLedgerTags(db, cy.id);
  return out;
}

/**
 * 补进来的店归品牌组（和 import:stores 的规则一样：非连锁、比对键互为前缀且 ≥3 个字符）：
 * 同品牌的店已经在组里就并进成员最多的那组；都还没归组就和它们新建一组。
 */
async function attachBrand(db: Db, cityId: number, storeId: number, key: string, name: string) {
  if (key.length < 3) return;
  const peers = (await db.select({ id: store.id, key: store.brandKey, name: store.name }).from(store)
    .where(and(eq(store.cityId, cityId), sql`${store.scale} <> '全国连锁'`, sql`${store.id} <> ${storeId}`)))
    .filter((x) => x.key && sameBrand(x.key, key));
  if (!peers.length) return;
  const open = await db.select({ s: storeBrand.storeId, g: storeBrand.brandGroupId }).from(storeBrand)
    .where(and(isNull(storeBrand.validTo), inArray(storeBrand.storeId, peers.map((x) => x.id))));
  let gid: number;
  if (open.length) {
    const size = new Map<number, number>();
    for (const { g } of open) size.set(g, (await db.select({ n: sql<number>`count(*)::int` }).from(storeBrand)
      .where(and(eq(storeBrand.brandGroupId, g), isNull(storeBrand.validTo))))[0]!.n);
    gid = [...size.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0];
  } else {
    const [g] = await db.insert(brandGroup).values({ cityId, name: brandOf(name), nameSource: "auto", brandKey: key })
      .returning({ id: brandGroup.id });
    gid = g!.id;
    await db.insert(storeBrand).values(peers.map((x) => ({ storeId: x.id, brandGroupId: gid, source: "auto" as const })));
  }
  await db.insert(storeBrand).values({ storeId, brandGroupId: gid, source: "auto" });
}

if (isMain(import.meta.url)) {
  const { db, pool } = createDb();
  console.log(JSON.stringify(await importMatches(db), null, 1));
  await pool.end();
}
