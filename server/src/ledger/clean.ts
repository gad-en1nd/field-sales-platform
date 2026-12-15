import { OFFSET_PAY } from "./format.ts";
import {
  ACCOUNT_CITY, ACCOUNT_FIX, ALIAS, ALIAS_RE, BLANK_CUSTOMER, CATEGORY_FIX, CHAIN_ACCOUNT, INTERNAL, PRODUCT_CATEGORY, RESALE,
} from "./lists.ts";
import { nameKey, parseArea, resaleCompany } from "./names.ts";
import type { RawRow } from "./read.ts";

/**
 * 账本清洗。输入几份对账单的原始行，输出：
 * - 每行清洗后的字段（规范客户名、分类、并入后的一级分类、收货城市）；
 * - 客户（同收货城市、同规范名合成一个，跨账套也合并）。
 */
export type Kind = "终端" | "终端·连锁账户" | "二批" | "内部往来";

export type CleanRow = RawRow & {
  rawCustomer: string;
  canonical: string;
  rowKind: "终端" | "二批" | "内部往来"; // 行级三分类
  excludeReason: string | null; // 内部抵账的行剔除
  month: string;
  shipCity: string; // 这一行的收货城市（区域解析不出来时为空）
  shipDistrict: string;
  customerKey: string; // 所属客户：收货城市 + 规范名
};

export type CleanCustomer = {
  key: string;
  shipCity: string; // 收货城市（带“市”字）
  shipDistrict: string;
  homeAccount: string; // 挂靠的已建城市账套：收货城市在已建城市里就是它，不在就挂回账套
  canonical: string;
  kind: Kind;
  note: string;
  accounts: Set<string>;
  aliases: Map<string, { account: string; raw: string; firstMonth: string }>;
};

export const normalizeLedgerAccount = (account: string) => Object.hasOwn(ACCOUNT_FIX, account) ? ACCOUNT_FIX[account]! : account;

const CITY_ACCOUNT = Object.fromEntries(Object.entries(ACCOUNT_CITY).map(([a, c]) => [c, a]));

/** 出现最多的值；一样多取金额大的，再一样取字面靠前的（定死，重跑结果不变） */
function mode(items: { v: string; amt: number }[]) {
  const m = new Map<string, { n: number; amt: number }>();
  for (const { v, amt } of items) {
    const x = m.get(v) ?? { n: 0, amt: 0 };
    x.n++; x.amt += amt;
    m.set(v, x);
  }
  return [...m.entries()].sort((a, b) => b[1].n - a[1].n || b[1].amt - a[1].amt || (a[0] < b[0] ? -1 : 1))[0]?.[0];
}

export function cleanLedger(raw: RawRow[]) {
  // 1. 写法合并：人工对照 → 正则 → 只差大小写空格括号的统一成最近一次下单的写法
  const rows = raw.map((r) => {
    const rawCustomer = r.customer || BLANK_CUSTOMER;
    let n = ALIAS[rawCustomer] ?? rawCustomer;
    for (const [re, to] of ALIAS_RE) if (re.test(n)) n = to;
    return { r, rawCustomer, n };
  });
  const latest = new Map<string, { date: string; i: number; n: string }>();
  rows.forEach((x, i) => {
    const k = nameKey(x.n);
    const cur = latest.get(k);
    // 同一天的按读入顺序取后面的（稳定排序的“最后一个”）
    if (!cur || x.r.date > cur.date || (x.r.date === cur.date && i > cur.i)) latest.set(k, { date: x.r.date, i, n: x.n });
  });

  // 2. “未分类”按同一产品在其他行的分类补齐；多种分类取出现最多的，一样多取字面靠前的（pandas mode()[0]）
  const fixed = rows.map((x) => CATEGORY_FIX[x.r.category] ?? x.r.category);
  const byProduct = new Map<string, Map<string, number>>();
  rows.forEach((x, i) => {
    if (fixed[i] === "未分类" || !x.r.product) return;
    const m = byProduct.get(x.r.product) ?? new Map<string, number>();
    m.set(fixed[i]!, (m.get(fixed[i]!) ?? 0) + 1);
    byProduct.set(x.r.product, m);
  });
  const known = (p: string) => {
    const m = byProduct.get(p);
    if (!m) return undefined;
    return [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]![0];
  };

  // 3. 三分类：二批按公司合并；内部往来名单或结算方式为 OFFSET_PAY 的行算内部往来
  const out: CleanRow[] = rows.map((x, i) => {
    let canonical = latest.get(nameKey(x.n))!.n;
    let rowKind: CleanRow["rowKind"] = "终端";
    if (canonical in RESALE) { rowKind = "二批"; canonical = resaleCompany(canonical); }
    const offset = x.r.payMethod === OFFSET_PAY;
    if (canonical in INTERNAL || offset) rowKind = "内部往来";
    const category = fixed[i] === "未分类" ? known(x.r.product) ?? PRODUCT_CATEGORY[x.r.product] ?? "未分类" : fixed[i]!;
    const [shipCity, shipDistrict] = parseArea(x.r.area);
    return {
      ...x.r, account: normalizeLedgerAccount(x.r.account), category, rawCustomer: x.rawCustomer, canonical, rowKind,
      excludeReason: offset ? OFFSET_PAY : null, month: x.r.date.slice(0, 7), shipCity, shipDistrict, customerKey: "",
    };
  });

  // 4. 客户的收货城市：同一账套 + 规范名的行里出现最多的收货城市；都没写的取账套所在城市
  const byAcct = new Map<string, CleanRow[]>();
  for (const r of out) {
    const k = `${r.account}|${r.canonical}`;
    const g = byAcct.get(k);
    if (g) g.push(r); else byAcct.set(k, [r]);
  }
  const customers = new Map<string, CleanCustomer>();
  for (const [, rs] of byAcct) {
    const { account, canonical } = rs[0]!;
    const shipCity = mode(rs.filter((r) => r.shipCity).map((r) => ({ v: r.shipCity, amt: r.amount })))
      ?? ACCOUNT_CITY[account] ?? `${account}市`;
    const shipDistrict = mode(rs.filter((r) => r.shipCity === shipCity && r.shipDistrict)
      .map((r) => ({ v: r.shipDistrict, amt: r.amount }))) ?? "";
    const key = `${shipCity}|${canonical}`;
    const c = customers.get(key) ?? {
      key, shipCity, shipDistrict, canonical, homeAccount: CITY_ACCOUNT[shipCity] ?? account,
      kind: "终端" as Kind, note: "", accounts: new Set<string>(), aliases: new Map(),
    };
    c.accounts.add(account);
    for (const r of rs) {
      r.customerKey = key;
      const ak = `${r.account}|${r.rawCustomer}`;
      const a = c.aliases.get(ak);
      if (!a) c.aliases.set(ak, { account: r.account, raw: r.rawCustomer, firstMonth: r.month });
      else if (r.month < a.firstMonth) a.firstMonth = r.month;
    }
    customers.set(key, c);
  }

  // 5. 客户分类：名单优先；终端里的连锁账户单独标
  const rowsOf = new Map<string, CleanRow[]>();
  for (const r of out) {
    const g = rowsOf.get(r.customerKey);
    if (g) g.push(r); else rowsOf.set(r.customerKey, [r]);
  }
  for (const c of customers.values()) {
    const rs = rowsOf.get(c.key)!;
    const kinds = new Set(rs.filter((r) => !r.excludeReason).map((r) => r.rowKind));
    c.kind = c.canonical in INTERNAL ? "内部往来" : kinds.has("二批") ? "二批"
      : kinds.size === 0 ? "内部往来" : CHAIN_ACCOUNT.has(c.canonical) ? "终端·连锁账户" : "终端";
    c.note = INTERNAL[c.canonical] ?? resaleNotes()[c.canonical] ?? "";
    // 收货城市不在已建城市、又来自好几个账套的：挂到金额最大的账套
    if (!(c.shipCity in CITY_ACCOUNT) && c.accounts.size > 1) {
      const amt = new Map<string, number>();
      for (const r of rs) amt.set(r.account, (amt.get(r.account) ?? 0) + r.amount);
      c.homeAccount = [...amt.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    }
  }
  return { rows: out, customers, rowsOf };
}

let notes: Record<string, string> | undefined;
/** 合并后每家二批公司的备注：名下各原始写法的备注拼起来 */
export function resaleNotes() {
  if (notes) return notes;
  const m: Record<string, string[]> = {};
  for (const [orig, note] of Object.entries(RESALE)) {
    const c = resaleCompany(orig);
    m[c] ??= [];
    if (note && !m[c].includes(note)) m[c].push(note);
  }
  notes = Object.fromEntries(Object.entries(m).map(([c, v]) => [c, v.join("；")]));
  return notes;
}

/** 终端（含连锁账户）才进画像、用量基准和标签 */
export const isTerminal = (k: Kind) => k === "终端" || k === "终端·连锁账户";
