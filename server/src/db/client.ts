import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { config } from "../config.ts";
import * as schema from "./schema/index.ts";

// date 列按字符串 'YYYY-MM-DD' 取回，不转成 JS Date（避免时区把日期挪一天）
pg.types.setTypeParser(1082, (v) => v);

export function createDb(url = config.databaseUrl) {
  const pool = new pg.Pool({ connectionString: url, max: 10, options: "-c timezone=Asia/Shanghai" });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  return { db, pool };
}

export type Db = ReturnType<typeof createDb>["db"];
