import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import type { Db } from "../src/db/client.ts";
import { customer, ledgerLine } from "../src/db/schema/index.ts";
import { importLedger, ledgerFiles } from "../src/import/ledger.ts";
import { HEADERS, TOTAL_LABEL } from "../src/ledger/format.ts";
import { freshDb } from "./helpers.ts";

// 对账单导入：用现造的虚构对账单验证清洗、客户合并和分类（名单见 src/ledger/lists.ts）。
const HEAD = Object.values(HEADERS);
const row = (account: string, area: string, name: string, date: string, category: string, amount: number, pay = "现结") =>
  [account, "表1", "1", area, pay, name, date, category, "", `${category}一号`, category === "乳制品" ? "箱" : "件", 1, amount, amount, amount * 0.8, amount * 0.1];
const book = (rows: unknown[][]) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([HEAD, ...rows, [TOTAL_LABEL]]), "表1");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
};

let db: Db, pool: { end(): Promise<void> }, dir: string;
let res: Awaited<ReturnType<typeof importLedger>>;

describe("对账单导入", () => {
  beforeAll(async () => {
    ({ db, pool } = await freshDb());
    dir = mkdtempSync(join(tmpdir(), "fieldops-ledger-"));
    const area = "示例市示例东区";
    writeFileSync(join(dir, "2025年8月_示例账单.xlsx"), book([
      row("示例", area, "样品咖啡管", "2025-08-03", "乳制品", 100),
      row("示例", area, "示例供应链", "2025-08-05", "乳制品", 1000),
    ]));
    writeFileSync(join(dir, "2025年9月_示例账单.xlsx"), book([
      row("示范", area, "样品咖啡馆", "2025-09-03", "乳制品", 200),
      row("示范", area, "示例连锁奶茶-一店", "2025-09-04", "辅料", 300),
      row("示范", area, "示例展会", "2025-09-05", "辅料", 50),
    ]));
    res = await importLedger(db, ledgerFiles(dir));
  }, 60_000);
  afterAll(async () => { await pool?.end(); if (dir) rmSync(dir, { recursive: true, force: true }); });

  it("合计行不入库，改过名的账套并成一个", async () => {
    expect([res.files, res.rows]).toEqual([2, 5]);
    const lines = await db.select({ a: ledgerLine.ledgerAccount }).from(ledgerLine);
    expect(new Set(lines.map((l) => l.a))).toEqual(new Set(["示例"]));
  });
  it("错别字写法合并成同一客户，金额相加", async () => {
    const p = res.profiles.filter((x) => x.key.endsWith("|样品咖啡馆"));
    expect(p).toHaveLength(1);
    expect(p[0]!.amt).toBe(300);
  });
  it("终端、连锁账户、二批、内部往来各归各类", async () => {
    const kindOf = async (n: string) => (await db.select().from(customer).where(eq(customer.canonicalName, n)))[0]?.kind;
    expect(await kindOf("样品咖啡馆")).toBe("终端");
    expect(await kindOf("示例连锁奶茶")).toBe("终端·连锁账户");
    expect(await kindOf("示例供应链有限公司")).toBe("二批");
    expect(await kindOf("示例展会")).toBe("内部往来");
  });
});
