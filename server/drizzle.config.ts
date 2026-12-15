import { defineConfig } from "drizzle-kit";

// 只用来生成迁移 SQL；执行迁移走 src/db/migrate.ts（同时跑手写的触发器与约束）
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://fieldops@127.0.0.1:5432/fieldops_dev" },
});
