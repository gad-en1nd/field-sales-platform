import { inArray } from "drizzle-orm";
import { LIVE_CITY_STATUS } from "../domain/enums.ts";
import { seedMilkBrands } from "../domain/milk-brands.ts";
import type { Db } from "../db/client.ts";
import { createDb } from "../db/client.ts";
import { city } from "../db/schema/index.ts";
import { isMain } from "../main-guard.ts";

/**
 * 示例城市（虚构，行政区划代码 999 开头）。只有状态是“试运行”或“上线”的城市对外放出；
 * 部署时换成真实城市和高德 adcode。
 */
export const CITIES = [
  { code: "SL", name: "示例", adcode: "999100", status: "试运行" },
  { code: "YC", name: "乙城", adcode: "999200", status: "未上线" },
  { code: "BC", name: "丙城", adcode: "999300", status: "未上线" },
] as const;

export async function importCities(db: Db) {
  const r = await db.insert(city).values(CITIES.map((c) => ({ ...c }))).onConflictDoNothing().returning({ id: city.id });
  const opened = await db.select({ id: city.id }).from(city).where(inArray(city.status, [...LIVE_CITY_STATUS]));
  for (const c of opened) await seedMilkBrands(db, c.id);
  return r.length;
}

if (isMain(import.meta.url)) {
  const { db, pool } = createDb();
  console.log(`城市：新增 ${await importCities(db)} 座`);
  await pool.end();
}
