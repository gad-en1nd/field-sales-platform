import { sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";

// 带前缀的可读编号，如 SL-S-000123。库里另有内部主键 id。
const KINDS = {
  user: { seq: "code_seq_user", letter: "U", width: 6, perCity: false },
  salesperson: { seq: "code_seq_salesperson", letter: "P", width: 3, perCity: true },
  store: { seq: "code_seq_store", letter: "S", width: 6, perCity: true },
  customer: { seq: "code_seq_customer", letter: "C", width: 5, perCity: true },
  checkin: { seq: "code_seq_checkin", letter: "K", width: 7, perCity: true },
  handover: { seq: "code_seq_handover", letter: "H", width: 5, perCity: true },
  store_report: { seq: "code_seq_store_report", letter: "R", width: 5, perCity: true },
} as const;
export type CodeKind = keyof typeof KINDS;

export function formatCode(kind: CodeKind, n: number, cityCode?: string) {
  const k = KINDS[kind];
  const num = String(n).padStart(k.width, "0");
  if (!k.perCity) return `${k.letter}-${num}`;
  if (!cityCode) throw new Error(`${kind} 编号要带城市前缀`);
  return `${cityCode}-${k.letter}-${num}`;
}

/** 一次取 count 个序号（批量导入用） */
export async function nextCodes(db: Db, kind: CodeKind, count: number, cityCode?: string) {
  if (count === 0) return [];
  const r = await db.execute<{ n: string }>(
    sql`select nextval(${KINDS[kind].seq}::regclass) as n from generate_series(1, ${count})`,
  );
  return r.rows.map((x) => formatCode(kind, Number(x.n), cityCode));
}

export async function nextCode(db: Db, kind: CodeKind, cityCode?: string) {
  return (await nextCodes(db, kind, 1, cityCode))[0]!;
}

export const districtCode = (cityCode: string, adcode: string) => `${cityCode}-D-${adcode}`;
