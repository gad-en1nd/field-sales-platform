import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import {
  customer, customerMonth, customerStore, importBatch, ledgerPeriod, signal, store, storeBrand, storeTagMonth,
} from "../db/schema/index.ts";
import { getSetting } from "../domain/settings.ts";
import { volTier } from "./profile.ts";

/**
 * 门店的账本标签，每月存一份。只读库里的数：
 * - coop：已合作·奶 + 辅料 / 只买奶 / 只买辅料 / 其他品类；对应客户都超过 lapsed_days 没下单 → 曾经合作；
 *   没对上客户的：同品牌组里有已合作门店 → 同品牌已合作，否则未合作；全国连锁两样都不标。
 * - vol：月用奶档位（对应各客户月均用奶相加）；stable / warn / drop：任一对应客户有就标。
 * 同品牌按品牌组算（运营可调）。
 */
export const COOP = ["coop_multi", "coop_milk_only", "coop_aux_only", "coop_other", "past_coop", "coop_brand", "not_coop"] as const;

const dayNum = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86400000;

export async function refreshLedgerTags(db: Db, cityId: number, account?: string) {
  const [period] = await db.select().from(ledgerPeriod).where(eq(ledgerPeriod.cityId, cityId));
  if (!period) return { month: null, tags: 0 };
  const month = period.periodEnd.slice(0, 7);
  const months = (await db.selectDistinct({ m: importBatch.month }).from(importBatch).where(and(eq(importBatch.status, "完成"), account ? eq(importBatch.ledgerAccount, account) : undefined)))
    .map((r) => r.m).sort();
  const stableDays = (await getSetting(db, "stable_days")).value;
  const lapsedDays = (await getSetting(db, "lapsed_days")).value;
  const tiers = (await getSetting<number[]>(db, "milk_box_tiers")).value;

  const stores = await db.select({ id: store.id, scale: store.scale }).from(store).where(eq(store.cityId, cityId));
  const links = await db.select({ storeId: customerStore.storeId, customerId: customerStore.customerId })
    .from(customerStore).innerJoin(store, eq(store.id, customerStore.storeId)).innerJoin(customer, eq(customer.id, customerStore.customerId))
    .where(and(eq(store.cityId, cityId), eq(customer.cityId, cityId), isNull(customerStore.validTo), isNotNull(customerStore.storeId),
      inArray(customer.kind, ["终端", "终端·连锁账户"])));
  const custIds = [...new Set(links.map((l) => l.customerId))];

  // 每个客户的画像：只从月度汇总算（正向供货），和 ledger/profile.ts 同一口径
  const cm = custIds.length ? await db.select().from(customerMonth).where(inArray(customerMonth.customerId, custIds)) : [];
  const prof = new Map<number, { box: number; aux: boolean; stable: boolean; lapsed: boolean }>();
  for (const id of custIds) {
    const rs = cm.filter((r) => r.customerId === id && r.orderDays > 0);
    if (!rs.length) continue; // 只有退款、没有正向供货的不算已合作
    const first = rs.map((r) => r.month).sort()[0]!;
    const span = Math.max(1, months.filter((m) => m >= first).length);
    const last = rs.map((r) => r.lastOrderDate!).sort().at(-1)!;
    prof.set(id, {
      box: rs.reduce((s, r) => s + Math.trunc(r.milkBox), 0) / span,
      aux: rs.some((r) => r.auxAmt > 0),
      stable: rs.reduce((s, r) => s + r.orderDays, 0) >= stableDays,
      lapsed: dayNum(period.periodEnd) - dayNum(last) > lapsedDays,
    });
  }
  const sig = custIds.length ? await db.select({ c: signal.customerId, kind: signal.kind, value: signal.value }).from(signal)
    .where(and(eq(signal.month, month), inArray(signal.customerId, custIds), inArray(signal.kind, ["断档", "用量下滑"]))) : [];

  const custOf = new Map<number, number[]>();
  for (const l of links) if (prof.has(l.customerId)) custOf.set(l.storeId!, [...(custOf.get(l.storeId!) ?? []), l.customerId]);
  const brand = new Map((await db.select({ s: storeBrand.storeId, g: storeBrand.brandGroupId }).from(storeBrand)
    .innerJoin(store, eq(store.id, storeBrand.storeId)).where(and(eq(store.cityId, cityId), isNull(storeBrand.validTo))))
    .map((r) => [r.s, r.g]));
  const coopGroups = new Set([...custOf.keys()].map((s) => brand.get(s)).filter((g) => g != null));

  type Row = typeof storeTagMonth.$inferInsert;
  const rows: Row[] = [];
  const put = (storeId: number, tagKey: string, value: unknown) => rows.push({ storeId, month, tagKey, value, source: "ledger" });
  for (const s of stores) {
    const cs = custOf.get(s.id);
    if (cs) {
      const ps = cs.map((c) => prof.get(c)!);
      const box = ps.reduce((a, p) => a + p.box, 0), aux = ps.some((p) => p.aux);
      put(s.id, "coop", ps.every((p) => p.lapsed) ? "past_coop"
        : box && aux ? "coop_multi" : box ? "coop_milk_only" : aux ? "coop_aux_only" : "coop_other");
      if (box) put(s.id, "vol", { tier: volTier(box, tiers), box: Math.round(box * 10) / 10 });
      if (ps.some((p) => p.stable)) put(s.id, "stable", true);
      const w = sig.filter((x) => cs.includes(x.c) && x.kind === "断档");
      if (w.length) put(s.id, "warn", { gap: Math.max(...w.map((x) => (x.value as { gap: number }).gap)) });
      const d = sig.filter((x) => cs.includes(x.c) && x.kind === "用量下滑");
      if (d.length) put(s.id, "drop", { ratio: Math.max(...d.map((x) => (x.value as { ratio: number }).ratio)) });
    } else if (s.scale !== "全国连锁") {
      const g = brand.get(s.id);
      put(s.id, "coop", g != null && coopGroups.has(g) ? "coop_brand" : "not_coop");
    }
  }
  await db.transaction(async (tx) => {
    await tx.delete(storeTagMonth).where(and(eq(storeTagMonth.month, month), eq(storeTagMonth.source, "ledger"),
      inArray(storeTagMonth.storeId, sql`(select id from store where city_id = ${cityId})`)));
    for (let i = 0; i < rows.length; i += 1000) await tx.insert(storeTagMonth).values(rows.slice(i, i + 1000));
  });
  return { month, tags: rows.length };
}
