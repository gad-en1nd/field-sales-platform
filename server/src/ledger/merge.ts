// 客户合并：客户采购里把未归类的客户合并成一张，或并入一家已归类的客户。
// 账本行改挂到留下的客户；别名不动，还挂在原客户上，拆开时按别名把账本行挂回去。再导对账单时 import/ledger.ts 照样挂过去。
import { and, eq, inArray, isNull, isNotNull, sql } from "drizzle-orm";
import { HttpError } from "../app.ts";
import type { Actor } from "../access/policy.ts";
import type { Db } from "../db/client.ts";
import { change, customer, customerAlias, customerMerge, customerStore, ledgerLine } from "../db/schema/index.ts";
import { recomputeCity } from "../import/ledger.ts";

const bad = (m: string) => new HttpError(409, "conflict", m);

/** from 合并进 into。from 必须是本城的终端客户、还没对上门店（未归类）；into 可以是已归类的 */
export async function mergeCustomers(db: Db, a: Actor, cityId: number, fromCodes: string[], intoCode: string) {
  const codes = [...new Set(fromCodes)].filter((c) => c !== intoCode);
  if (!codes.length) throw new HttpError(400, "bad_request", "至少选一张要合并的卡片");
  const cs = await db.select().from(customer).where(and(eq(customer.cityId, cityId), inArray(customer.code, [...codes, intoCode]))).for("update");
  const into = cs.find((c) => c.code === intoCode), from = cs.filter((c) => codes.includes(c.code));
  if (!into || from.length !== codes.length) throw new HttpError(400, "bad_request", "客户必须都属于所选城市");
  if ([into, ...from].some((c) => c.kind !== "终端")) throw bad("只有终端客户能合并（连锁账户、二批、内部往来不行）");
  const ids = [into.id, ...from.map((c) => c.id)];
  const already = await db.select({ f: customerMerge.fromCustomerId }).from(customerMerge).where(and(inArray(customerMerge.fromCustomerId, ids), isNull(customerMerge.undoneAt)));
  if (already.length) throw bad("有卡片已经合并过了，刷新后再试");
  const placed = await db.select({ c: customerStore.customerId }).from(customerStore)
    .where(and(inArray(customerStore.customerId, from.map((c) => c.id)), isNull(customerStore.validTo), isNotNull(customerStore.storeId)));
  if (placed.length) throw bad("只能合并未归类的卡片；已归类的只能当合并目标");
  for (const f of from) {
    await db.insert(customerMerge).values({ fromCustomerId: f.id, intoCustomerId: into.id, mergedBy: a.userId });
    // 之前并进 f 的，一并改指向 into（f 的账本行里已经有它们）
    await db.update(customerMerge).set({ intoCustomerId: into.id }).where(and(eq(customerMerge.intoCustomerId, f.id), isNull(customerMerge.undoneAt)));
    await db.update(ledgerLine).set({ customerId: into.id }).where(eq(ledgerLine.customerId, f.id));
    await db.update(customerStore).set({ validTo: new Date() }).where(and(eq(customerStore.customerId, f.id), isNull(customerStore.validTo)));
    // 月度更新里还挂着的人工处理：合并了就不用再处理
    const open = await db.select().from(change).where(and(eq(change.customerId, f.id), eq(change.kind, "新客户"), eq(change.confirmStatus, "待确认")));
    for (const ch of open) await db.update(change).set({ confirmStatus: "已驳回", confirmedBy: a.userId, confirmedAt: new Date(),
      after: { ...(ch.after as object ?? {}), merged: { code: into.code, name: into.canonicalName } } }).where(eq(change.id, ch.id));
  }
  await recomputeCity(db, cityId);
  return { into: into.code, merged: from.map((c) => c.code) };
}

/** 拆开一次合并：按原客户的别名把账本行挂回去 */
export async function unmerge(db: Db, a: Actor, mergeId: number) {
  const [m] = await db.select().from(customerMerge).where(eq(customerMerge.id, mergeId)).for("update");
  if (!m || m.undoneAt) throw bad("这次合并已经拆开过了");
  const [f] = await db.select().from(customer).where(eq(customer.id, m.fromCustomerId));
  if (!f || !a.cityIds.includes(f.cityId)) throw new HttpError(403, "forbidden", "没有权限");
  await db.update(ledgerLine).set({ customerId: f.id }).where(and(eq(ledgerLine.customerId, m.intoCustomerId),
    sql`(${ledgerLine.ledgerAccount}, ${ledgerLine.rawCustomerName}) in (select ledger_account, raw_name from customer_alias where customer_id = ${f.id})`));
  await db.update(customerMerge).set({ undoneAt: new Date(), undoneBy: a.userId }).where(eq(customerMerge.id, m.id));
  await recomputeCity(db, f.cityId);
  return { code: f.code };
}

/** 并进这些客户的（还没拆开的）：客户采购卡片上的“含账本写法”和详情里的拆开 */
export async function mergedInto(db: Db, intoIds: number[]) {
  if (!intoIds.length) return [];
  const ms = await db.select({ id: customerMerge.id, into: customerMerge.intoCustomerId, from: customer.id, code: customer.code, name: customer.canonicalName, at: customerMerge.mergedAt })
    .from(customerMerge).innerJoin(customer, eq(customer.id, customerMerge.fromCustomerId))
    .where(and(inArray(customerMerge.intoCustomerId, intoIds), isNull(customerMerge.undoneAt)));
  const al = ms.length ? await db.select({ c: customerAlias.customerId, n: customerAlias.rawName }).from(customerAlias).where(inArray(customerAlias.customerId, ms.map((m) => m.from))) : [];
  return ms.map((m) => ({ ...m, aliases: [...new Set([m.name, ...al.filter((x) => x.c === m.from).map((x) => x.n)])] }));
}
