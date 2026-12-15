// 门店比对：这个月采到的 POI 对上库里的店，算出变化。纯函数，不碰数据库，便于测试。
import { type AmapPoi, bizOf, brandKey, isPaused, lngLat, sameBrand } from "../domain/storeRules.ts";

export type OldStore = {
  id: number; poiId: string | null; name: string; brandKey: string | null; lng: number; lat: number;
  status: string; source: string;
  suspectThisMonth?: boolean; // 这个月刚标的疑似关店（同月重跑不升级成下线）
  missedMonths?: number; // 这一轮连续搜不到里，这个月以外已经记过几个月
  coop: boolean; // 有客户对上（已合作）
  history: boolean; // 有客户关系、打卡或清单
  tel: string | null; hours: string | null; address: string; typecode: string | null; paused: boolean;
};
export type Snap = { name: string; tel: string | null; hours: string | null; typecode: string; rating: number | null; cost: number | null; photoCount: number; paused: boolean };
export type Change =
  | { kind: "新店"; poi: AmapPoi; biz: string; snap: Snap }
  | { kind: "信息变化"; storeId: number; fields: Record<string, [unknown, unknown]>; snap: Snap; poi: AmapPoi }
  | { kind: "换招牌"; storeId: number; from: string; to: string; confirm: boolean; snap: Snap; poi: AmapPoi }
  | { kind: "暂停营业"; storeId: number; snap: Snap; poi: AmapPoi }
  | { kind: "重新出现"; storeId: number; snap: Snap; poi: AmapPoi }
  | { kind: "疑似关店"; storeId: number }
  | { kind: "下线"; storeId: number; confirm: boolean }
  | { kind: "疑似换ID"; storeId: number; fromPoi: string | null; poi: AmapPoi; confirm: boolean; meters: number; snap: Snap }
  | { kind: "照常"; storeId: number; snap: Snap; poi: AmapPoi }; // 没变化，只写这个月的快照

const str = (v: unknown) => (typeof v === "string" ? v : "");
export const snapOf = (p: AmapPoi): Snap => {
  const b = p.business ?? {};
  return {
    name: p.name, tel: str(b.tel).replace(/;/g, " / ") || null, hours: str(b.opentime_week) || str(b.opentime_today) || null,
    typecode: p.typecode, rating: b.rating ? Number(b.rating) : null, cost: b.cost ? Math.round(Number(b.cost)) : null,
    photoCount: Array.isArray(p.photos) ? p.photos.length : 0, paused: isPaused(p.name),
  };
};
export const meters = (a: [number, number], b: [number, number]) => {
  const r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLng = (b[0] - a[0]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
};
/** 同品牌门店相距多少米内按同一家处理（演示值） */
export const NEAR = 80;
/** 累计几个月搜不到才下线（演示值，最小 2） */
export const OFFLINE_AFTER = 3;

/**
 * old：库里这座城还在管的店（在营、疑似关店，以及没 POI 的销售上报店）；pois：这个月采到的（已按区县过滤）。
 * complete=false（采集没跑完）时不判“搜不到”，只处理采到的。
 */
export function compare(old: OldStore[], pois: AmapPoi[], kwIds: Set<string>, complete = true): Change[] {
  const out: Change[] = [];
  const byPoi = new Map(old.filter((s) => s.poiId).map((s) => [s.poiId!, s]));
  const kept = pois.filter((p) => bizOf(p, kwIds) || byPoi.has(p.id)); // 库里已有的店照常对，即使类型码变了
  const seen = new Set<number>(), used = new Set<string>();

  for (const p of kept) {
    const s = byPoi.get(p.id);
    if (!s) continue;
    seen.add(s.id); used.add(p.id);
    const snap = snapOf(p), bk = brandKey(p.name);
    if (s.brandKey && !sameBrand(s.brandKey, bk) && s.brandKey !== bk) { out.push({ kind: "换招牌", storeId: s.id, from: s.name, to: p.name, confirm: s.coop, snap, poi: p }); continue; }
    if (s.status === "疑似关店") { out.push({ kind: "重新出现", storeId: s.id, snap, poi: p }); continue; }
    if (snap.paused && !s.paused) { out.push({ kind: "暂停营业", storeId: s.id, snap, poi: p }); continue; }
    const fields: Record<string, [unknown, unknown]> = {};
    if ((s.tel ?? null) !== snap.tel && snap.tel) fields.电话 = [s.tel, snap.tel];
    if ((s.hours ?? null) !== snap.hours && snap.hours) fields.营业时间 = [s.hours, snap.hours];
    if (str(p.address) && s.address !== str(p.address)) fields.地址 = [s.address, str(p.address)];
    if (s.typecode && s.typecode !== snap.typecode) fields.类型 = [s.typecode, snap.typecode];
    if (s.name !== p.name) fields.店名 = [s.name, p.name];
    out.push(Object.keys(fields).length ? { kind: "信息变化", storeId: s.id, fields, snap, poi: p } : { kind: "照常", storeId: s.id, snap, poi: p });
  }

  const fresh = kept.filter((p) => !used.has(p.id) && bizOf(p, kwIds));
  const near = (s: OldStore, p: AmapPoi) => meters([s.lng, s.lat], lngLat(p));
  if (complete) {
    for (const s of old) {
      if (seen.has(s.id) || (s.status !== "在营" && s.status !== "疑似关店")) continue;
      // 旧 ID 消失、附近（NEAR 米内）出现同品牌的新 ID：疑似换 ID；销售上报的店（没 POI）被高德收录也走这里
      const cand = fresh.filter((p) => !used.has(p.id) && s.brandKey && sameBrand(s.brandKey, brandKey(p.name)) && near(s, p) <= NEAR)
        .sort((a, b) => near(s, a) - near(s, b))[0];
      if (cand) {
        used.add(cand.id);
        out.push({ kind: "疑似换ID", storeId: s.id, fromPoi: s.poiId, poi: cand, confirm: !!s.poiId && s.history, meters: Math.round(near(s, cand)), snap: snapOf(cand) });
        continue;
      }
      if (!s.poiId) continue; // 销售上报还没被收录的店不判关店
      if (s.status === "在营") out.push({ kind: "疑似关店", storeId: s.id });
      else if (s.suspectThisMonth) continue;
      else if (Math.max(1, s.missedMonths ?? 0) + 1 < OFFLINE_AFTER) out.push({ kind: "疑似关店", storeId: s.id });
      else out.push({ kind: "下线", storeId: s.id, confirm: s.coop });
    }
  }
  // 新店：NEAR 米内没有同品牌的旧店
  const live = old.filter((s) => s.status === "在营" || s.status === "疑似关店");
  for (const p of fresh) {
    if (used.has(p.id)) continue;
    const bk = brandKey(p.name);
    if (live.some((s) => s.brandKey && sameBrand(s.brandKey, bk) && near(s, p) <= NEAR)) continue;
    used.add(p.id);
    out.push({ kind: "新店", poi: p, biz: bizOf(p, kwIds)!, snap: snapOf(p) });
  }
  return out;
}
