import { sql, type SQL } from "drizzle-orm";
import { bigint, timestamp } from "drizzle-orm/pg-core";

// 约定：内部主键 id 自增；对外另有带前缀的可读编号 code；
// 时间用 timestamptz，业务日期用 date，时区 Asia/Shanghai；坐标存 GCJ-02；会变的关系带 valid_from / valid_to。

export const id = () => bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity();
export const ref = (name: string) => bigint(name, { mode: "number" });
export const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
export const createdAt = () => ts("created_at").notNull().defaultNow();
/** 谁建的这一行；系统导入为空 */
export const createdBy = () => ref("created_by");

/** 枚举值统一用 text + CHECK，方便以后加值（不用改 PG 枚举类型） */
const inList = (col: string, values: readonly string[]) =>
  `${col} in (${values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ")})`;
export const oneOf = (col: string, values: readonly string[]): SQL => sql.raw(inList(col, values));
/** 可空列：空，或在取值范围内 */
export const oneOfOrNull = (col: string, values: readonly string[]): SQL =>
  sql.raw(`${col} is null or ${inList(col, values)}`);

/** 'YYYY-MM' 月份格式 */
export const monthCheck = (col: string): SQL => sql.raw(`${col} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`);
