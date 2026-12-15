import { and, eq, inArray } from "drizzle-orm";
import { createDb, type Db } from "../db/client.ts";
import { city, district, districtOwner, salesperson } from "../db/schema/index.ts";
import { nextCode } from "../domain/codes.ts";
import { seedDefaultSettings } from "../domain/settings.ts";
import { isMain } from "../main-guard.ts";

/**
 * 示例的人员与分区：先建两份销售档案（先建档、后开号）
 * - 销售甲：三个区
 * - 总部直管：其余区县
 * 只建一次，已有就跳过。
 */
const PEOPLE = [
  { name: "销售甲", color: "#5b7fd6", avatarChar: null, districts: ["示例东区", "示例南区", "示例新区"] },
  { name: "总部直管", color: "#4f9a8e", avatarChar: "总", districts: ["示例西区", "示例北区", "示例东县", "示例西县"] },
];

export async function seedDemoOrg(db: Db, from = new Date()) {
  await seedDefaultSettings(db);
  const [c] = await db.select().from(city).where(eq(city.code, "SL"));
  if (!c) throw new Error("先跑 import:cities");
  const out: Record<string, string> = {};
  for (const p of PEOPLE) {
    let [sp] = await db.select().from(salesperson).where(and(eq(salesperson.cityId, c.id), eq(salesperson.name, p.name)));
    if (!sp) {
      [sp] = await db.insert(salesperson).values({
        code: await nextCode(db, "salesperson", c.code), cityId: c.id, name: p.name, color: p.color, avatarChar: p.avatarChar,
      }).returning();
    }
    out[p.name] = sp!.code;
    const ds = await db.select().from(district).where(and(eq(district.cityId, c.id), inArray(district.name, p.districts)));
    if (ds.length !== p.districts.length) throw new Error(`${p.name} 的区县没找全，先跑 import:districts`);
    for (const d of ds) {
      const [cur] = await db.select().from(districtOwner).where(eq(districtOwner.districtId, d.id)).limit(1);
      if (!cur) await db.insert(districtOwner).values({ districtId: d.id, salespersonId: sp!.id, validFrom: from });
    }
  }
  return out;
}

if (isMain(import.meta.url)) {
  const { db, pool } = createDb();
  console.log("销售档案", await seedDemoOrg(db));
  await pool.end();
}
