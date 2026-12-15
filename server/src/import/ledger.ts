import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { createDb, type Db } from "../db/client.ts";
import {
  city, customer, customerAlias, customerMerge, customerMonth, importBatch, ledgerLine, ledgerPeriod, product, signal, store,
} from "../db/schema/index.ts";
import { nextCodes } from "../domain/codes.ts";
import { LIVE_CITY_STATUS } from "../domain/enums.ts";
import { getSetting, type SettingKey } from "../domain/settings.ts";
import { type CleanCustomer, cleanLedger, isTerminal, normalizeLedgerAccount } from "../ledger/clean.ts";
import { ACCOUNT_CITY } from "../ledger/lists.ts";
import { applyBoost, monthRows, type Profile, profileOf, reasons, type Rules } from "../ledger/profile.ts";
import { monthOfFile, type RawRow, readLedger, readLedgerFile } from "../ledger/read.ts";
import { refreshLedgerTags } from "../ledger/tags.ts";
import { isMain } from "../main-guard.ts";
import { chunks } from "./util.ts";

/**
 * 导入对账单。每次都把目录里所有文件一起清洗：
 * 写法合并要看全部月份（“统一成最近一次下单的写法”），只导一个月会和其他月对不上。
 * - 同月同账套再导入：旧批次标“已被替换”、旧账本行删掉，换成新的；
 * - 客户按“收货城市 + 规范名”找已有的，找不到才新建、发编号；
 * - 客户月度汇总全部重算；信号只算最新一个月（期末所在月），旧月份的信号不动。
 */
export const LEDGER_DIR = process.env.LEDGER_DIR ?? "";

export function ledgerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return ledgerFiles(p);
    return /\.xlsx$/i.test(f) && !f.startsWith("~$") ? [p] : [];
  }).sort();
}

const lastDay = (month: string) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

export async function loadRules(db: Db) {
  const keys = ["stable_days", "warn_gap_mult", "warn_min_gap_days", "drop_ratio", "boost_ratio", "boost_min_days",
    "lapsed_days", "milk_box_tiers"] as const satisfies readonly SettingKey[];
  const got = Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await getSetting<unknown>(db, k)])));
  const v = (k: (typeof keys)[number]) => got[k]!.value as number;
  const rules: Rules = {
    stableDays: v("stable_days"), warnGapMult: v("warn_gap_mult"), warnMinGapDays: v("warn_min_gap_days"),
    dropRatio: v("drop_ratio"), boostRatio: v("boost_ratio"), boostMinDays: v("boost_min_days"), lapsedDays: v("lapsed_days"),
  };
  const versions = Object.fromEntries(keys.map((k) => [k, got[k]!.version as number]));
  return { rules, tiers: got.milk_box_tiers!.value as number[], versions };
}

type Workbook = ReturnType<typeof readLedger>;
type ScopedCity = { id: number; name: string };
export const LEDGER_CITY_ERROR = "对账单账套必须全部属于所选城市";

export function assertLedgerCity(workbook: Workbook, c: ScopedCity) {
  if (!workbook.rows.length || workbook.rows.some((r) => normalizeLedgerAccount(r.account) !== c.name)) throw new Error(LEDGER_CITY_ERROR);
}

export async function importLedger(db: Db, files: string[], importedBy: number | null = null) {
  const read = await Promise.all(files.map(readLedgerFile));
  return writeLedger(db, read, importedBy);
}

export function importCityLedger(db: Db, workbook: Workbook, importedBy: number, scope: ScopedCity) {
  return writeLedger(db, [workbook], importedBy, scope);
}

type CityImportResult = { rows: number; months: string[]; newCustomers: number; signals: number; profiles: Profile[] };
type FullImportResult = CityImportResult & {
  files: number; customers: number; kinds: Record<string, number>; terminalWithSupply: number; stable: number;
  warn: number; drop: number; boost: number; lapsed: number; medians: Record<string, number | null>;
  outsideCities: number; tags: Awaited<ReturnType<typeof refreshLedgerTags>>[];
};
function writeLedger(db: Db, read: Workbook[], importedBy: number | null, scope: ScopedCity): Promise<CityImportResult>;
function writeLedger(db: Db, read: Workbook[], importedBy: number | null): Promise<FullImportResult>;
async function writeLedger(db: Db, read: Workbook[], importedBy: number | null, scope?: ScopedCity) {
  if (!read.length) throw new Error("没有对账单文件：用 LEDGER_DIR 或命令行参数给出目录");
  const fileOf: number[] = [];
  const raw: RawRow[] = [];
  read.forEach((f, i) => { for (const r of f.rows) { raw.push(r); fileOf.push(i); } });
  const { rows, customers, rowsOf } = cleanLedger(raw);
  const months = [...new Set(rows.map((r) => r.month))].sort();
  if (scope && (!rows.length || rows.some((r) => r.account !== scope.name))) throw new Error(LEDGER_CITY_ERROR);

  const { rules, versions } = await loadRules(db);

  const res = await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    const cities = scope
      ? await tx.select().from(city).where(eq(city.name, scope.name)).for("update")
      : await tx.select().from(city);
    if (scope && (cities.length !== 1 || cities[0]!.id !== scope.id || !LIVE_CITY_STATUS.some((status) => status === cities[0]!.status))) {
      throw new Error(LEDGER_CITY_ERROR);
    }
    const cityByAccount = new Map(cities.map((c) => [c.name, c]));
    for (const a of new Set(rows.map((r) => r.account))) if (!cityByAccount.has(a)) throw new Error(`账套“${a}”不在城市表里`);

    // 1. 批次（一份文件一批）；同月同账套已有的标“已被替换”，它的账本行删掉
    const batchIds: number[] = [];
    for (const [i, f] of read.entries()) {
      const month = monthOfFile(f.fileName);
      const accounts = new Set(f.rows.map((r) => r.account));
      if (!scope && accounts.size !== 1) throw new Error(`${f.fileName}：一份文件里有 ${accounts.size} 个账套`);
      const account = rows[fileOf.indexOf(i)]!.account; // 已并入（示范 → 示例）
      const old = await tx.select().from(importBatch)
        .where(and(eq(importBatch.month, month), eq(importBatch.ledgerAccount, account), eq(importBatch.status, "完成")));
      for (const o of old) {
        await tx.delete(ledgerLine).where(and(eq(ledgerLine.batchId, o.id), scope ? eq(ledgerLine.ledgerAccount, scope.name) : undefined));
        await tx.update(importBatch).set({ status: "已被替换" }).where(eq(importBatch.id, o.id));
      }
      const [b] = await tx.insert(importBatch).values({
        month, ledgerAccount: account, fileName: f.fileName, fileSha256: f.sha256, rows: f.rows.length,
        status: "导入中", replacedBatchId: old[0]?.id ?? null, importedBy,
      }).returning({ id: importBatch.id });
      batchIds.push(b!.id);
    }

    // 2. 客户与别名
    const existing = new Map((await tx.select().from(customer)).map((c) => [`${c.shipCity}|${c.canonicalName}`, c]));
    if (scope) {
      for (const [key, c] of customers) {
        const e = existing.get(key);
        if (c.homeAccount !== scope.name || (e && e.cityId !== scope.id)) customers.delete(key);
      }
    }
    const custId = new Map<string, number>();
    const fresh = [...customers.values()].filter((c) => !existing.has(c.key));
    const byCity = new Map<number, CleanCustomer[]>();
    for (const c of fresh) {
      const cid = cityByAccount.get(c.homeAccount)!.id;
      byCity.set(cid, [...(byCity.get(cid) ?? []), c]);
    }
    for (const [cid, cs] of byCity) {
      const code = cities.find((c) => c.id === cid)!.code;
      for (const part of chunks(cs)) {
        const codes = await nextCodes(t, "customer", part.length, code);
        const ins = await tx.insert(customer).values(part.map((c, i) => ({
          code: codes[i]!, cityId: cid, shipCity: c.shipCity, shipDistrict: c.shipDistrict || null,
          canonicalName: c.canonical, kind: c.kind, note: c.note || null,
        }))).returning({ id: customer.id });
        part.forEach((c, i) => custId.set(c.key, ins[i]!.id));
      }
    }
    for (const c of customers.values()) {
      const e = existing.get(c.key);
      if (!e) continue;
      custId.set(c.key, e.id);
      const cid = cityByAccount.get(c.homeAccount)!.id;
      if (e.kind !== c.kind || (e.note ?? "") !== c.note || e.cityId !== cid || (e.shipDistrict ?? "") !== c.shipDistrict) {
        await tx.update(customer).set({ kind: c.kind, note: c.note || null, cityId: cid, shipDistrict: c.shipDistrict || null })
          .where(eq(customer.id, e.id));
      }
    }
    const aliases = [...customers.values()].flatMap((c) => [...c.aliases.values()].map((a) => ({
      customerId: custId.get(c.key)!, ledgerAccount: a.account, rawName: a.raw, firstMonth: a.firstMonth,
    })));
    for (const part of chunks(aliases)) {
      await tx.insert(customerAlias).values(part).onConflictDoUpdate({
        target: [customerAlias.ledgerAccount, customerAlias.rawName],
        set: { customerId: sql`excluded.customer_id`, firstMonth: sql`least(${customerAlias.firstMonth}, excluded.first_month)` },
        setWhere: scope ? sql`exists (select 1 from customer where id = ${customerAlias.customerId} and city_id = ${scope.id})` : undefined,
      });
    }

    // 3. 产品：分类取出现最多的那个
    const cat = new Map<string, Map<string, number>>();
    for (const r of rows) {
      if (!r.product) continue;
      const m = cat.get(r.product) ?? new Map<string, number>();
      m.set(r.category, (m.get(r.category) ?? 0) + 1);
      cat.set(r.product, m);
    }
    const prods = [...cat.entries()].map(([name, m]) => ({
      name, category: [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]![0],
    }));
    for (const part of chunks(prods)) {
      const insert = tx.insert(product).values(part);
      if (scope) await insert.onConflictDoNothing({ target: product.name });
      else await insert.onConflictDoUpdate({ target: product.name, set: { category: sql`excluded.category` } });
    }
    const prodId = new Map((await tx.select({ id: product.id, name: product.name }).from(product)).map((p) => [p.name, p.id]));

    // 4. 账本行；客户采购里合并过的客户，账本行挂到合并后的客户
    const into = new Map((await tx.select().from(customerMerge).where(isNull(customerMerge.undoneAt))).map((m) => [m.fromCustomerId, m.intoCustomerId]));
    const owner = (id: number | undefined) => (id == null ? null : into.get(id) ?? id);
    const lines = rows.map((r, i) => ({
      batchId: batchIds[fileOf[i]!]!, customerId: owner(custId.get(r.customerKey)), ledgerAccount: r.account,
      rawCustomerName: r.rawCustomer, shipCity: r.shipCity || null, date: r.date,
      productId: r.product ? prodId.get(r.product)! : null, productName: r.product, category: r.category,
      subcategory: r.subcategory, quantity: r.quantity, unit: r.unit || null, isRefund: r.amount < 0,
      unitPrice: r.unitPrice, amount: r.amount, cost: r.cost, grossProfit: r.grossProfit, payMethod: r.payMethod || null,
      excluded: r.excludeReason != null, excludeReason: r.excludeReason,
      sourceRef: r.seq ? `${r.sheet}#${r.seq}` : null,
    }));
    for (const part of chunks(lines, 1000)) await tx.insert(ledgerLine).values(part);
    await tx.update(importBatch).set({ status: "完成" }).where(inArray(importBatch.id, batchIds));

    // 5. 期末：每城最新一份账本的月末
    const latest = new Map<string, string>();
    for (const [i, f] of read.entries()) {
      const a = rows[fileOf.indexOf(i)]!.account, m = monthOfFile(f.fileName);
      if (!latest.has(a) || m > latest.get(a)!) latest.set(a, m);
    }
    for (const [a, m] of latest) {
      await tx.insert(ledgerPeriod).values({ cityId: cityByAccount.get(a)!.id, periodEnd: lastDay(m) })
        .onConflictDoUpdate({ target: ledgerPeriod.cityId, set: { periodEnd: scope ? sql`greatest(${ledgerPeriod.periodEnd}, ${lastDay(m)}::date)` : lastDay(m), updatedAt: new Date() } });
    }
    const periods = new Map((await tx.select().from(ledgerPeriod)).map((p) => [p.cityId, p.periodEnd]));

    if (scope) {
      const signals = await recomputeCityLedger(t, scope, periods.get(scope.id)!, rules, versions);
      const tags = [await refreshLedgerTags(t, scope.id, scope.name)];
      return { rows: rows.length, months, newCustomers: fresh.length, signals, profiles: [], tags };
    }

    // 6. 客户月度汇总：全部重算
    const ids = [...custId.values()];
    for (const part of chunks(ids, 1000)) await tx.delete(customerMonth).where(inArray(customerMonth.customerId, part));
    const cm = [...customers.values()].flatMap((c) => [...monthRows(rowsOf.get(c.key)!).entries()].map(([month, m]) => ({
      customerId: custId.get(c.key)!, month, milkBox: m.milkBox, milkAmt: m.amt.milk, coffeeAmt: m.amt.coffee,
      auxAmt: m.amt.aux, otherAmt: m.amt.other, refundAmt: m.refund, orderDays: m.dates.size, lastOrderDate: m.last || null,
    })));
    for (const part of chunks(cm, 1000)) await tx.insert(customerMonth).values(part);

    // 7. 信号：最新一个月，按挂靠城市算增强的中位数
    const sigMonth = months.at(-1)!;
    const profiles = new Map<number, Profile[]>();
    const keyOf = new Map<Profile, CleanCustomer>();
    for (const c of customers.values()) {
      if (!isTerminal(c.kind)) continue;
      const cid = cityByAccount.get(c.homeAccount)!.id;
      const p = profileOf(c.key, rowsOf.get(c.key)!, months, periods.get(cid)!, rules);
      if (!p) continue;
      profiles.set(cid, [...(profiles.get(cid) ?? []), p]);
      keyOf.set(p, c);
    }
    await tx.delete(signal).where(and(eq(signal.month, sigMonth), inArray(signal.kind, ["断档", "用量下滑", "增强"])));
    const sigs = [];
    const medians: Record<string, number | null> = {};
    for (const [cid, ps] of profiles) {
      const cityRow = cities.find((c) => c.id === cid)!;
      const med = applyBoost(ps, rules);
      medians[cityRow.name] = med;
      for (const p of ps) {
        for (const s of reasons(p, cityRow.name, med)) {
          sigs.push({ customerId: custId.get(keyOf.get(p)!.key)!, month: sigMonth, kind: s.kind, value: s.value, reason: s.reason, ruleVersions: versions });
        }
      }
    }
    for (const part of chunks(sigs)) await tx.insert(signal).values(part);
    // 有合并的城市：上面按清洗后的客户算的汇总和信号不对，按账本行重算一遍
    if (into.size) {
      const mergedCities = new Set((await tx.select({ c: customer.cityId }).from(customer).where(inArray(customer.id, [...into.values()]))).map((x) => x.c));
      for (const cid of mergedCities) {
        const cityRow = cities.find((c) => c.id === cid);
        if (cityRow && periods.get(cid)) await recomputeCityLedger(t, { id: cid, name: cityRow.name }, periods.get(cid)!, rules, versions);
      }
    }

    const all = [...profiles.values()].flat();
    const kinds = [...customers.values()].reduce<Record<string, number>>((m, c) => ({ ...m, [c.kind]: (m[c.kind] ?? 0) + 1 }), {});
    return {
      files: read.length, rows: rows.length, months, customers: customers.size, newCustomers: fresh.length, kinds,
      terminalWithSupply: all.length, stable: all.filter((p) => p.stable).length, warn: all.filter((p) => p.warn).length,
      drop: all.filter((p) => p.drop).length, boost: all.filter((p) => p.boost).length, lapsed: all.filter((p) => p.lapsed).length,
      signals: sigs.length, medians, outsideCities: [...customers.values()].filter((c) => !(c.shipCity in invert(ACCOUNT_CITY))).length,
      profiles: all,
    };
  });
  if (scope) return res;
  // 有门店库的城市：门店的账本标签跟着重算（客户↔门店由 import:matches 和匹配页写）
  const withStores = await db.selectDistinct({ c: store.cityId }).from(store);
  const tags = [];
  for (const { c } of withStores) tags.push(await refreshLedgerTags(db, c));
  return { ...res, tags };
}

/**
 * 名单改了（某客户改判终端 / 二批），不重导对账单也让库里跟上：改这个客户的分类，
 * 再重算它所在城市的客户月度汇总、最新一月信号和门店账本标签。之后再导对账单，清洗按新名单得出同样的分类。
 */
export async function reclassifyCustomer(db: Db, canonicalName: string, kind: CleanCustomer["kind"]) {
  const { rules, versions } = await loadRules(db);
  return db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    const hit = await tx.update(customer).set({ kind, note: null }).where(eq(customer.canonicalName, canonicalName)).returning({ cityId: customer.cityId });
    const cities = [];
    for (const cid of new Set(hit.map((h) => h.cityId))) {
      const [c] = await tx.select().from(city).where(eq(city.id, cid));
      const [p] = await tx.select().from(ledgerPeriod).where(eq(ledgerPeriod.cityId, cid));
      if (!c || !p) continue;
      const signals = await recomputeCityLedger(t, { id: cid, name: c.name }, p.periodEnd, rules, versions);
      const tags = await refreshLedgerTags(t, cid, c.name);
      cities.push({ city: c.name, signals, tags });
    }
    return { customers: hit.length, cities };
  });
}

/** 重算一座城的客户月度汇总、最新一月信号和门店账本标签（客户合并、拆开后用）。在调用方的事务里跑 */
export async function recomputeCity(t: Db, cityId: number) {
  const { rules, versions } = await loadRules(t);
  const [c] = await t.select().from(city).where(eq(city.id, cityId));
  const [p] = await t.select().from(ledgerPeriod).where(eq(ledgerPeriod.cityId, cityId));
  if (!c || !p) return;
  await recomputeCityLedger(t, { id: cityId, name: c.name }, p.periodEnd, rules, versions);
  await refreshLedgerTags(t, cityId, c.name);
}

async function recomputeCityLedger(t: Db, c: ScopedCity, end: string, rules: Rules, versions: Record<string, number>) {
  const cityCustomers = t.select({ id: customer.id }).from(customer).where(eq(customer.cityId, c.id));
  const sigMonth = end.slice(0, 7);
  const active = await t.select({ id: customer.id, kind: customer.kind }).from(customer).where(eq(customer.cityId, c.id));
  const lines = await t.select({
    customerId: ledgerLine.customerId, date: ledgerLine.date, amount: ledgerLine.amount, category: ledgerLine.category,
    unit: ledgerLine.unit, quantity: ledgerLine.quantity, excludeReason: ledgerLine.excludeReason,
  }).from(ledgerLine).where(and(inArray(ledgerLine.customerId, cityCustomers), lte(ledgerLine.date, end)));
  const months = [...new Set([sigMonth, ...lines.map((r) => r.date.slice(0, 7))])].sort();
  const byCustomer = new Map<number, ReturnType<typeof toProfileLine>[]>();
  for (const r of lines) {
    const id = r.customerId!;
    if (!byCustomer.has(id)) byCustomer.set(id, []);
    byCustomer.get(id)!.push(toProfileLine(r));
  }
  await t.delete(customerMonth).where(inArray(customerMonth.customerId, cityCustomers));
  const summaries = [...byCustomer].flatMap(([id, rows]) => [...monthRows(rows)].map(([month, m]) => ({
    customerId: id, month, milkBox: m.milkBox, milkAmt: m.amt.milk, coffeeAmt: m.amt.coffee,
    auxAmt: m.amt.aux, otherAmt: m.amt.other, refundAmt: m.refund, orderDays: m.dates.size, lastOrderDate: m.last || null,
  })));
  for (const part of chunks(summaries, 1000)) await t.insert(customerMonth).values(part);
  const profiles = active.flatMap((cu) => {
    const profile = isTerminal(cu.kind as CleanCustomer["kind"]) ? profileOf(String(cu.id), byCustomer.get(cu.id) ?? [], months, end, rules) : null;
    return profile ? [profile] : [];
  });
  const median = applyBoost(profiles, rules);
  await t.delete(signal).where(and(eq(signal.month, sigMonth), inArray(signal.customerId, cityCustomers),
    inArray(signal.kind, ["断档", "用量下滑", "增强"])));
  const sigs = profiles.flatMap((p) => reasons(p, c.name, median).map((s) => ({
    ...s, customerId: Number(p.key), month: sigMonth, ruleVersions: versions,
  })));
  for (const part of chunks(sigs)) await t.insert(signal).values(part);
  return sigs.length;
}

function toProfileLine(r: { quantity: number | null; unit: string | null; date: string; amount: number; category: string; excludeReason: string | null }) {
  return { ...r, month: r.date.slice(0, 7), quantity: r.quantity ?? 0, unit: r.unit ?? "" };
}

const invert = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [v, k]));

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const dir = args[0] ?? LEDGER_DIR;
  if (!dir) throw new Error("用法：npm run import:ledger -- <对账单目录>，或设 LEDGER_DIR");
  const { db, pool } = createDb();
  const { profiles: _, ...summary } = await importLedger(db, ledgerFiles(dir));
  console.log(JSON.stringify(summary, null, 1));
  await pool.end();
}
