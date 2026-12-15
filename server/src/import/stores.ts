import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { eq, isNull } from "drizzle-orm";
import { createDb, type Db } from "../db/client.ts";
import { brandGroup, city, district, store, storeBrand, storeMonth, storePoi } from "../db/schema/index.ts";
import { nextCodes } from "../domain/codes.ts";
import {
  type AmapPoi, bizOf, brandKey, brandOf, CHAIN, isPaused, lngLat, sameBrand,
} from "../domain/storeRules.ts";
import { isMain } from "../main-guard.ts";
import { chunks, dataPath, shanghaiDate } from "./util.ts";

/**
 * 首次导入一座城的门店库。
 * 只新增库里还没有的 POI；之后的变化走月度更新，不走这里。
 */
export const PLACES = {
  demo: {
    cityAdcode: "999100",
    // pan = 按业态类型码采的一轮，kw = 关键词“咖啡”那一轮。示例数据由 scripts/make-demo-data.mjs 生成
    sources: ["demo-pan", "demo-kw"],
    kw: ["demo-kw"],
    cacheDirs: ["demo"],
  },
} as const;
export type Place = keyof typeof PLACES;

type Built = {
  poi: AmapPoi; biz: string; chain: boolean; bk: string; collectedOn: string;
  scale: "单店" | "本地多店" | "全国连锁";
};

/** 每个 POI 的采集日期 = 第一次出现在高德缓存响应里的那天（首次出现月按采集日期） */
function collectedDates(dirs: readonly string[], root: string) {
  const first = new Map<string, string>();
  for (const dir of dirs) {
    const cache = join(root, dir);
    if (!existsSync(cache)) continue; // 没有逐次响应缓存时用文件日期
    for (const f of readdirSync(cache)) {
      if (!f.endsWith(".json")) continue;
      const day = shanghaiDate(statSync(`${cache}/${f}`).mtime);
      const j = JSON.parse(readFileSync(`${cache}/${f}`, "utf8")) as { pois?: { id: string }[] };
      for (const p of j.pois ?? []) {
        const prev = first.get(p.id);
        if (!prev || day < prev) first.set(p.id, day);
      }
    }
  }
  return first;
}

export function buildStores(place: Place, cacheRoot = dataPath("raw")) {
  const cfg = PLACES[place];
  const pois = new Map<string, AmapPoi>();
  const kwIds = new Set<string>();
  const sourceDay = new Map<string, string>();
  for (const f of cfg.sources) {
    const file = dataPath("raw", `${f}.json`);
    const day = shanghaiDate(statSync(file).mtime);
    for (const p of (JSON.parse(readFileSync(file, "utf8")) as { pois: AmapPoi[] }).pois) {
      if (!pois.has(p.id)) { pois.set(p.id, p); sourceDay.set(p.id, day); }
      if ((cfg.kw as readonly string[]).includes(f)) kwIds.add(p.id);
    }
  }
  const dates = collectedDates(cfg.cacheDirs, cacheRoot);
  const kept = [...pois.values()].filter((p) => bizOf(p, kwIds));
  const out: Built[] = kept.map((p) => ({
    poi: p,
    biz: bizOf(p, kwIds)!,
    chain: CHAIN.test(p.name),
    bk: brandKey(p.name),
    collectedOn: dates.get(p.id) ?? sourceDay.get(p.id)!,
    scale: "单店",
  }));
  // 规模：全国连锁按店名；非连锁同品牌键 ≥2 家算本地多店。中央厨房以后人工标
  const n = new Map<string, number>();
  for (const o of out) if (!o.chain) n.set(o.bk, (n.get(o.bk) ?? 0) + 1);
  for (const o of out) o.scale = o.chain ? "全国连锁" : (n.get(o.bk) ?? 0) >= 2 ? "本地多店" : "单店";
  return out;
}

/** 同品牌组：非连锁门店按比对键互为前缀连成组，≥2 家才成组 */
export function buildBrandGroups(stores: Built[]) {
  const keys = [...new Set(stores.filter((s) => !s.chain).map((s) => s.bk))].filter((k) => k.length >= 3).sort();
  const parent = new Map(keys.map((k) => [k, k]));
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  // 排好序后，互为前缀的键一定挨在“前缀”后面一段，用栈只比较可能的前缀
  const stack: string[] = [];
  for (const k of keys) {
    while (stack.length && !k.startsWith(stack[stack.length - 1]!)) stack.pop();
    for (const s of stack) if (sameBrand(s, k)) parent.set(find(k), find(s));
    stack.push(k);
  }
  const groups = new Map<string, Built[]>();
  for (const s of stores) {
    if (s.chain || s.bk.length < 3) continue;
    const root = find(s.bk);
    groups.set(root, [...(groups.get(root) ?? []), s]);
  }
  return [...groups.entries()].filter(([, v]) => v.length >= 2).map(([root, members]) => {
    const names = new Map<string, number>();
    for (const m of members) { const b = brandOf(m.poi.name); names.set(b, (names.get(b) ?? 0) + 1); }
    const name = [...names.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0]![0];
    return { key: root, name, members };
  });
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function importStores(db: Db, place: Place, cacheRoot?: string) {
  const cfg = PLACES[place];
  const [c] = await db.select().from(city).where(eq(city.adcode, cfg.cityAdcode));
  if (!c) throw new Error(`城市 ${cfg.cityAdcode} 还没建，先跑 import:cities`);
  const ds = await db.select().from(district).where(eq(district.cityId, c.id));
  const byAdcode = new Map(ds.map((d) => [d.adcode, d.id]));
  if (!ds.length) throw new Error("区县还没导入，先跑 import:districts");

  const built = buildStores(place, cacheRoot);
  const existing = new Set(
    (await db.select({ poi: storePoi.poiId }).from(storePoi).where(isNull(storePoi.validTo))).map((r) => r.poi),
  );
  const fresh = built.filter((b) => !existing.has(b.poi.id));
  const noDistrict = fresh.filter((b) => !byAdcode.has(b.poi.adcode ?? "")).length;

  const poiToStore = new Map<string, number>();
  await db.transaction(async (tx) => {
    for (const part of chunks(fresh)) {
      const codes = await nextCodes(tx as unknown as Db, "store", part.length, c.code);
      const rows = await tx.insert(store).values(part.map((b, i) => {
        const [lng, lat] = lngLat(b.poi);
        const month = b.collectedOn.slice(0, 7);
        return {
          code: codes[i]!, cityId: c.id, districtId: byAdcode.get(b.poi.adcode ?? "") ?? null,
          name: b.poi.name, brandKey: b.bk, bizType: b.biz, address: str(b.poi.address), lng, lat,
          source: "amap", status: "在营", firstSeenMonth: month, lastSeenMonth: month, scale: b.scale,
        };
      })).returning({ id: store.id });
      part.forEach((b, i) => poiToStore.set(b.poi.id, rows[i]!.id));
      await tx.insert(storePoi).values(part.map((b) => ({
        storeId: poiToStore.get(b.poi.id)!, poiId: b.poi.id, validFrom: b.collectedOn,
      })));
      await tx.insert(storeMonth).values(part.map((b) => {
        const biz = b.poi.business ?? {};
        return {
          storeId: poiToStore.get(b.poi.id)!, month: b.collectedOn.slice(0, 7), name: b.poi.name,
          tel: str(biz.tel).replace(/;/g, " / ") || null,
          hours: str(biz.opentime_week) || str(biz.opentime_today) || null,
          typecode: b.poi.typecode, rating: biz.rating ? Number(biz.rating) : null,
          cost: biz.cost ? Math.round(Number(biz.cost)) : null,
          photoCount: Array.isArray(b.poi.photos) ? b.poi.photos.length : 0,
          paused: isPaused(b.poi.name), collectedOn: b.collectedOn,
        };
      }));
    }
    // 品牌组：只给这次新进来的门店自动归组；已有人工归组的店触发器会拦下
    const groups = buildBrandGroups(built).filter((g) => g.members.some((m) => poiToStore.has(m.poi.id)));
    for (const part of chunks(groups, 200)) {
      const gs = await tx.insert(brandGroup).values(part.map((g) => ({
        cityId: c.id, name: g.name, nameSource: "auto", brandKey: g.key,
      }))).returning({ id: brandGroup.id });
      const links = part.flatMap((g, i) => g.members.filter((m) => poiToStore.has(m.poi.id))
        .map((m) => ({ storeId: poiToStore.get(m.poi.id)!, brandGroupId: gs[i]!.id, source: "auto" })));
      for (const l of chunks(links)) await tx.insert(storeBrand).values(l);
    }
  });

  const count = <K extends string>(xs: Built[], f: (b: Built) => K) =>
    xs.reduce((m, b) => m.set(f(b), (m.get(f(b)) ?? 0) + 1), new Map<K, number>());
  return {
    built: built.length,
    inserted: fresh.length,
    noDistrict,
    biz: Object.fromEntries(count(built, (b) => b.biz)),
    chain: built.filter((b) => b.chain).length,
    scale: Object.fromEntries(count(built, (b) => b.scale)),
    months: Object.fromEntries(count(built, (b) => b.collectedOn.slice(0, 7))),
    brandGroups: buildBrandGroups(built).length,
  };
}

if (isMain(import.meta.url)) {
  const place = (process.argv[2] ?? "demo") as Place;
  if (!(place in PLACES)) throw new Error(`未知地点 ${place}`);
  const { db, pool } = createDb();
  console.log(JSON.stringify(await importStores(db, place), null, 1));
  await pool.end();
}
