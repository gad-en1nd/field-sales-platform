import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import * as XLSX from "xlsx";
import { HEADER_ROW, HEADERS, TOTAL_LABEL } from "./format.ts";
import { checkWorkbookZip, LEDGER_COLUMN_LIMIT, LEDGER_FILE_LIMIT, LEDGER_ROW_LIMIT } from "./workbook-limit.ts";

/**
 * 读一份对账单：表头位置、列名见 format.ts，
 * 汇总行和账套为空的行不要；数字列读不出来的当 0。
 */
export type RawRow = {
  account: string; // 账套
  area: string; // 区域原文（只用来解析收货城市，不入库）
  payMethod: string;
  customer: string; // 原始客户名（去首尾空白）
  date: string; // YYYY-MM-DD
  category: string; // 大类，空 = “未分类”
  subcategory: string; // 小类
  product: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  amount: number; // 销售金额
  cost: number; // 成本金额
  grossProfit: number; // 毛利
  sheet: string; // 分表
  seq: string; // 行号
};

const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
type Cell = string | number | boolean | null;

/** 按原值读（同 VBA 的 Value2）：套了日期格式的数字仍是序列号——纯数字的客户名可能被设成日期格式，按原值读才不会变成日期 */
const text = (v: Cell) => (v == null ? "" : String(v).trim());
const num = (v: Cell) => {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return 0;
};
/** 日期：序列号或“YYYY-MM-DD”文字 */
const day = (v: Cell) => {
  if (typeof v === "number") return new Date(EXCEL_EPOCH + Math.round(v * 86400000)).toISOString().slice(0, 10);
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v.trim())) return v.trim().slice(0, 10);
  return "";
};

export async function readLedgerFile(path: string) {
  return readLedger(readFileSync(path), basename(path));
}

export function readLedger(buf: Buffer, fileName: string, limited = false) {
  if (limited) {
    if (buf.length > LEDGER_FILE_LIMIT) throw new Error("对账单不能超过 10 MiB");
    checkWorkbookZip(buf);
  }
  const wb = XLSX.read(buf, { type: "buffer", cellDates: false, cellFormula: false, cellHTML: false, cellText: false });
  const ws = wb.Sheets[wb.SheetNames[0] ?? ""];
  if (!ws) throw new Error(`${fileName}：没有工作表`);
  if (limited) {
    if (wb.SheetNames.length !== 1 || !ws["!ref"]) throw new Error("请上传单工作表对账单");
    const range = XLSX.utils.decode_range(ws["!ref"]);
    if (range.e.r >= LEDGER_ROW_LIMIT + 2 || range.e.c >= LEDGER_COLUMN_LIMIT ||
        Object.keys(ws).some((k) => /^[A-Z]+\d+$/.test(k) && XLSX.utils.decode_cell(k).r >= LEDGER_ROW_LIMIT + 2)) {
      throw new Error("对账单的行数或列数超过上限");
    }
  }
  const grid = XLSX.utils.sheet_to_json<Cell[]>(ws, { header: 1, raw: true, defval: null, blankrows: false });
  const head = (grid[HEADER_ROW] ?? []).map(text);
  const col = Object.fromEntries(Object.entries(HEADERS).map(([k, h]) => {
    const i = head.indexOf(h);
    if (i < 0) throw new Error(`${fileName}：第 ${HEADER_ROW + 1} 行找不到表头“${h}”`);
    return [k, i];
  })) as Record<keyof typeof HEADERS, number>;

  const rows: RawRow[] = [];
  for (let r = HEADER_ROW + 1; r < grid.length; r++) {
    const vals = grid[r]!;
    const get = (k: keyof typeof HEADERS) => vals[col[k]] ?? null;
    const account = text(get("account"));
    if (!account || account === TOTAL_LABEL) continue;
    const date = day(get("date"));
    if (!date) throw new Error(`${fileName} 第 ${r + 1} 行：日期读不出来`);
    rows.push({
      account, area: text(get("area")), payMethod: text(get("payMethod")), customer: text(get("customer")), date,
      category: text(get("category")) || "未分类", subcategory: text(get("subcategory")) || "未分类",
      product: text(get("product")), unit: text(get("unit")), quantity: num(get("quantity")),
      unitPrice: num(get("unitPrice")), amount: num(get("amount")), cost: num(get("cost")),
      grossProfit: num(get("grossProfit")), sheet: text(get("sheet")), seq: text(get("seq")),
    });
  }
  return { rows, sha256: createHash("sha256").update(buf).digest("hex"), fileName };
}

/** 文件名里的月份：“2025年9月_示例账单.xlsx” → "2025-09" */
export function monthOfFile(name: string) {
  const m = /(\d{4})年(\d{1,2})月/.exec(name);
  if (!m || +m[2]! < 1 || +m[2]! > 12) throw new Error(`文件名里没有月份：${name}`);
  return `${m[1]}-${m[2]!.padStart(2, "0")}`;
}
