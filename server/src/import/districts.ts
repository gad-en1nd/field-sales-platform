import { readFileSync, statSync } from "node:fs";
import { eq } from "drizzle-orm";
import { createDb, type Db } from "../db/client.ts";
import { city, district } from "../db/schema/index.ts";
import { districtCode } from "../domain/codes.ts";
import { isMain } from "../main-guard.ts";
import { dataPath, shanghaiDate } from "./util.ts";

type Raw = { city: string; adcode: string; districts: { name: string; adcode: string; center: [number, number]; rings: [number, number][][] }[] };

/**
 * 官方区界（高德行政区查询，GCJ-02）。文件里已按约 30 米抽稀，原样入库。
 * 文件里 center 是 [纬度, 经度]，入库统一成 [经度, 纬度]。
 */
export async function importDistricts(db: Db, file = dataPath("districts", "demo.json")) {
  const raw = JSON.parse(readFileSync(file, "utf8")) as Raw;
  const [c] = await db.select().from(city).where(eq(city.adcode, raw.adcode));
  if (!c) throw new Error(`城市 ${raw.adcode} 还没建，先跑 import:cities`);
  const month = shanghaiDate(statSync(file).mtime).slice(0, 7);
  const rows = raw.districts.map((d) => ({
    code: districtCode(c.code, d.adcode),
    cityId: c.id,
    name: d.name,
    adcode: d.adcode,
    center: [d.center[1], d.center[0]] as [number, number],
    boundary: d.rings,
    boundaryMonth: month,
  }));
  const r = await db.insert(district).values(rows).onConflictDoNothing().returning({ id: district.id });
  return { total: rows.length, inserted: r.length, points: rows.reduce((s, d) => s + d.boundary.reduce((a, x) => a + x.length, 0), 0) };
}

if (isMain(import.meta.url)) {
  const { db, pool } = createDb();
  const r = await importDistricts(db);
  console.log(`区县：共 ${r.total}，新增 ${r.inserted}，区界点 ${r.points}`);
  await pool.end();
}
