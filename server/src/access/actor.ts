import { and, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Db } from "../db/client.ts";
import { appUser, city, districtOwner, salesperson, userRole } from "../db/schema/index.ts";
import { LIVE_CITY_STATUS, type Role } from "../domain/enums.ts";
import type { Actor } from "./policy.ts";

/** 此刻有效：valid_from ≤ now 且（valid_to 为空或 > now） */
export const openAt = (from: PgColumn, to: PgColumn, now = new Date()) =>
  and(lte(from, now), or(isNull(to), gt(to, now)));

/** 一个账号此刻可选的身份（登录后选）。没开号的销售档案不会出现在这里 */
export async function openRoles(db: Db, userId: number, now = new Date()) {
  return db.select({
    id: userRole.id, role: userRole.role, cityId: userRole.cityId, salespersonId: userRole.salespersonId,
    cityName: city.name, salespersonName: salesperson.name, salespersonStatus: salesperson.status,
  }).from(userRole)
    .leftJoin(city, eq(city.id, userRole.cityId))
    .leftJoin(salesperson, eq(salesperson.id, userRole.salespersonId))
    .where(and(eq(userRole.userId, userId), openAt(userRole.validFrom, userRole.validTo, now)));
}

export async function liveCityIds(db: Db) {
  return (await db.select({ id: city.id }).from(city).where(inArray(city.status, [...LIVE_CITY_STATUS]))).map((c) => c.id);
}

/**
 * 按选中的身份装出 Actor。城市运营可管多座城：选“城市运营”时，他所有有效的运营身份的城市都算。
 * 返回 null = 身份已失效（被收回、账号停用、销售离职）。
 */
export async function loadActor(db: Db, userId: number, roleId: number, now = new Date()): Promise<Actor | null> {
  const [u] = await db.select().from(appUser).where(eq(appUser.id, userId));
  if (!u || u.status !== "在职") return null;
  const roles = await openRoles(db, userId, now);
  const picked = roles.find((r) => r.id === roleId);
  if (!picked) return null;
  const role = picked.role as Role;
  const live = await liveCityIds(db);

  let cityIds: number[];
  if (role === "hq_admin") cityIds = live;
  else if (role === "city_ops") cityIds = roles.filter((r) => r.role === "city_ops").map((r) => r.cityId!).filter((c) => live.includes(c));
  else cityIds = live.includes(picked.cityId!) ? [picked.cityId!] : [];

  let ownDistrictIds: number[] = [];
  if (role === "sales") {
    if (picked.salespersonStatus !== "在职") return null;
    ownDistrictIds = (await db.select({ id: districtOwner.districtId }).from(districtOwner).where(and(
      eq(districtOwner.salespersonId, picked.salespersonId!),
      openAt(districtOwner.validFrom, districtOwner.validTo, now),
    ))).map((d) => d.id);
  }
  return { userId, roleId, role, cityIds, salespersonId: picked.salespersonId, ownDistrictIds };
}
