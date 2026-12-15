import { randomBytes } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.ts";
import { createDb, type Db } from "../src/db/client.ts";
import { runMigrations } from "../src/db/migrate.ts";
import { importCities } from "../src/import/cities.ts";
import { importDistricts } from "../src/import/districts.ts";
import { seedDemoOrg } from "../src/import/org-demo.ts";
import { importStores } from "../src/import/stores.ts";
import { seedTestAccounts, TEST_ACCOUNTS } from "../src/import/test-accounts.ts";

export const TEST_DB = process.env.TEST_DATABASE_URL ?? "postgres://fieldops@127.0.0.1:5432/fieldops_test";

/** 清空测试库，从迁移重建，导入示例城市、区界与门店、人员分区、测试账号（每次随机密码） */
export async function freshDb() {
  const c = new pg.Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
  await c.end();
  await runMigrations(TEST_DB);
  const { db, pool } = createDb(TEST_DB);
  await importCities(db);
  await importDistricts(db);
  const stores = await importStores(db, "demo", process.env.TEST_POI_CACHE_DIR);
  const people = await seedDemoOrg(db, new Date("2025-11-04T00:00:00+08:00"));
  const password = `T${randomBytes(9).toString("base64url")}9`;
  await seedTestAccounts(db, password);
  return { db, pool, password, stores, people };
}

export function appFor(db: Db) {
  return buildApp(db);
}

export const PHONE = Object.fromEntries(TEST_ACCOUNTS.map((t) => [t.name, t.phone])) as Record<string, string>;

/** 登录并返回带 cookie 的请求函数 */
export async function login(app: ReturnType<typeof buildApp>, phone: string, password: string) {
  const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { phone, password } });
  if (r.statusCode !== 200) throw new Error(`登录失败 ${r.statusCode} ${r.body}`);
  const cookie = r.cookies.find((c) => c.name === "fo_session")!;
  const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: unknown) =>
    app.inject({ method, url, payload: payload as object, cookies: { fo_session: cookie.value } });
  return { call, body: r.json(), token: cookie.value };
}
