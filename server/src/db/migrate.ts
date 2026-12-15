import { migrate } from "drizzle-orm/node-postgres/migrator";
import { fileURLToPath } from "node:url";
import { isMain } from "../main-guard.ts";
import { createDb } from "./client.ts";

export async function runMigrations(url?: string) {
  const { db, pool } = createDb(url);
  try {
    await migrate(db, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  } finally {
    await pool.end();
  }
}

if (isMain(import.meta.url)) {
  await runMigrations();
  console.log("迁移完成");
}
