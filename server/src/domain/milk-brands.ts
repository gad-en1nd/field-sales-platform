import { sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";

export async function seedMilkBrands(db: Db, cityId: number) {
  await db.execute(sql`insert into milk_brand (city_id, name, is_default, sort)
    select ${cityId}, name, is_default, sort from milk_brand
    where city_id is null and is_default and deleted_at is null
    on conflict (city_id, name) do nothing`);
}
