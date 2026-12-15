import { createDb } from "../db/client.ts";
import type { CleanCustomer } from "../ledger/clean.ts";
import { isMain } from "../main-guard.ts";
import { reclassifyCustomer } from "./ledger.ts";

// 用法：npm run reclassify -- <客户规范名> <终端|终端·连锁账户|二批|内部往来>（先改 ledger/lists.ts 的名单，再跑这个让库里跟上）
const KINDS = ["终端", "终端·连锁账户", "二批", "内部往来"];
if (isMain(import.meta.url)) {
  const [name, kind] = process.argv.slice(2);
  if (!name || !kind || !KINDS.includes(kind)) throw new Error("用法：npm run reclassify -- <客户规范名> <终端|终端·连锁账户|二批|内部往来>");
  const { db, pool } = createDb();
  console.log(JSON.stringify(await reclassifyCustomer(db, name, kind as CleanCustomer["kind"]), null, 1));
  await pool.end();
}
