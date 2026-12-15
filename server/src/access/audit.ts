import { sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { auditLog } from "../db/schema/index.ts";
import type { Actor } from "./policy.ts";

const fields: Record<string, readonly string[]> = {
  app_user: ["code", "name", "status", "roles"],
  auth_password: [],
  user_role: ["role", "cityId", "salespersonId", "validFrom", "validTo"],
  salesperson: ["code", "name", "color", "avatarChar", "status"],
  district_owner: ["districtId", "salespersonId", "validFrom", "validTo"],
  handover: ["code", "districtId", "fromSpId", "toSpId", "mode", "effectiveAt", "status", "movedCards", "note"],
  quota: [],
  plan_item: ["planId", "storeId", "lane", "reason", "weekday", "source", "status"],
  checkin: ["code", "store", "flags", "result", "gapReason", "promisedDate", "note", "reviewStatus", "rejectReason", "inPlan", "planItemId", "created", "prevStatus"],
  store: ["status", "offlineReason", "offlineAt", "sourceCheckinId"],
  store_phone: ["code"],
  store_report: ["store", "name", "district", "result"],
  brand_group: ["name", "stores"],
  store_brand: ["group"],
  month_update: ["month"],
  change: ["status", "store", "verdict"],
  fin_note: ["note"],
  milk_brand: ["name"],
  setting: ["version", "value"],
};

export const maskAuditText = (s: string) => s.replace(/(?<!\d)1\d{10}(?!\d)/g, "****");
const sensitive = /phone|tel(?:ephone)?$|password|secret|hash|contact|answers|token|session|cookie|wechat|手机|电话|密码|联系方式|微信|称呼/i;
function safeValue(v: unknown): unknown {
  if (typeof v === "string") return maskAuditText(v);
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(safeValue);
  if (v && typeof v === "object") return undefined;
  if (typeof v === "number" && /^1\d{10}$/.test(String(v))) return "****";
  return v;
}

export function auditPayload(table: string, v: unknown): unknown {
  if (v == null) return null;
  if (table === "quota" && Array.isArray(v)) return v.filter((n) => Number.isInteger(n) && n >= 0 && n <= 30).slice(0, 7);
  if (typeof v !== "object" || Array.isArray(v)) return null;
  return Object.fromEntries(Object.entries(v).filter(([k]) => fields[table]?.includes(k) && !sensitive.test(k)).map(([k, value]) => {
    if (k === "roles" && Array.isArray(value)) {
      return [k, value.map((r) => auditPayload("user_role", r))];
    }
    return [k, safeValue(value)];
  }));
}

export async function audit(
  db: Db,
  actor: Pick<Actor, "userId" | "roleId"> | null,
  e: { table: string; cityId?: number | null; rowId: number | string; action: "insert" | "update" | "delete" | "read"; before?: unknown; after?: unknown; note?: string },
) {
  const rowId = String(e.rowId);
  await db.insert(auditLog).values({
    at: sql`clock_timestamp()`,
    actorUserId: actor?.userId ?? null,
    actorRoleId: actor?.roleId ?? null,
    cityId: e.cityId === undefined ? sql`audit_target_city(${e.table}, ${rowId}, now())` : e.cityId,
    tableName: e.table,
    rowId: maskAuditText(rowId),
    action: e.action,
    before: auditPayload(e.table, e.before),
    after: auditPayload(e.table, e.after),
    note: e.note ? maskAuditText(e.note) : null,
  });
}
