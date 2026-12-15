import { and, desc, eq, lte } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { districtOwner, storeReport } from "../db/schema/index.ts";
import { type Actor, type StoreFacts, canViewCity, visitScope } from "./policy.ts";

type VisibleStore = StoreFacts & { id: number; status: string };

export async function hiddenFrom(db: Db, a: Actor, s: VisibleStore) {
  if (!canViewCity(a, s.cityId)) return true;
  if (a.role !== "sales" || !["待审核", "驳回"].includes(s.status)) return false;
  const [r] = await db.select({ sp: storeReport.reporterSpId }).from(storeReport)
    .where(and(eq(storeReport.storeId, s.id), eq(storeReport.reporterSpId, a.salespersonId ?? -1))).limit(1);
  return !r;
}

/** 当前有权限的片区无需查历史，其他片区仅认已经结束的负责人时段。 */
export async function visitCutoff(db: Db, a: Actor, s: StoreFacts, now: Date) {
  if (visitScope(a, s) !== "own" || s.districtId == null || a.salespersonId == null) return null;
  const [h] = await db.select({ at: districtOwner.validTo }).from(districtOwner).where(and(
    eq(districtOwner.districtId, s.districtId), eq(districtOwner.salespersonId, a.salespersonId),
    lte(districtOwner.validTo, now),
  )).orderBy(desc(districtOwner.validTo)).limit(1);
  return h?.at ?? null;
}

const HISTORICAL_FIELDS = ["milk", "vol", "src", "need"];
export function historicalAnswers(answers: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(answers).filter(([key, val]) => HISTORICAL_FIELDS.includes(key) && (typeof val === "string" || Array.isArray(val) && val.every((v) => typeof v === "string"))));
}
