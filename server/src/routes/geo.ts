import { and, asc, eq, inArray } from "drizzle-orm";
import { openAt } from "../access/actor.ts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { canViewCity } from "../access/policy.ts";
import { actorOf, deny, notFound } from "../app.ts";
import type { Db } from "../db/client.ts";
import { city, district, districtOwner, salesperson } from "../db/schema/index.ts";

export async function cityByCode(db: Db, code: string) {
  const [c] = await db.select().from(city).where(eq(city.code, code));
  if (!c) throw notFound("没有这座城市");
  return c;
}

// /me 初始化与 /cities 共用同一份身份范围，避免两处权限逻辑漂移。
export async function visibleCities(db: Db, ids: number[]) {
  if (!ids.length) return [];
  return db.select({ code: city.code, name: city.name, adcode: city.adcode, status: city.status })
    .from(city).where(inArray(city.id, ids)).orderBy(asc(city.id));
}

/** 城市、区县、区界（GCJ-02）与当前负责人。只放出已上线且身份范围内的城市 */
export const geoRoutes = (db: Db) => async (app: FastifyInstance) => {
  app.get("/api/cities", async (req) => {
    return visibleCities(db, actorOf(req).cityIds);
  });

  app.get("/api/districts", async (req) => {
    const q = z.object({ city: z.string(), geo: z.enum(["0", "1"]).default("1") }).parse(req.query);
    const c = await cityByCode(db, q.city);
    if (!canViewCity(actorOf(req), c.id)) throw deny("看不到这座城市");
    const rows = await db.select({
      id: district.id, code: district.code, name: district.name, adcode: district.adcode, center: district.center,
      boundary: district.boundary, boundaryMonth: district.boundaryMonth,
      ownerCode: salesperson.code, ownerName: salesperson.name, ownerColor: salesperson.color,
    }).from(district)
      .leftJoin(districtOwner, and(eq(districtOwner.districtId, district.id), openAt(districtOwner.validFrom, districtOwner.validTo)))
      .leftJoin(salesperson, eq(salesperson.id, districtOwner.salespersonId))
      .where(eq(district.cityId, c.id)).orderBy(asc(district.adcode));
    return rows.map(({ boundary, ownerCode, ownerName, ownerColor, ...d }) => ({
      ...d,
      ...(q.geo === "1" ? { boundary } : {}),
      owner: ownerCode ? { code: ownerCode, name: ownerName, color: ownerColor } : null,
    }));
  });
};
