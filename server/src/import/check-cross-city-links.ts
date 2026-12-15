import { eq, ne } from "drizzle-orm";
import { createDb, type Db } from "../db/client.ts";
import { customer, customerStore, store } from "../db/schema/index.ts";
import { isMain } from "../main-guard.ts";

export function crossCityLinks(db: Db) {
  return db.select({ linkId: customerStore.id, customerCode: customer.code, storeCode: store.code }).from(customerStore)
    .innerJoin(customer, eq(customer.id, customerStore.customerId))
    .innerJoin(store, eq(store.id, customerStore.storeId))
    .where(ne(customer.cityId, store.cityId)).orderBy(customerStore.id);
}

if (isMain(import.meta.url)) {
  const { db, pool } = createDb();
  try {
    for (const row of await crossCityLinks(db)) console.log(JSON.stringify(row));
  } catch {
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
