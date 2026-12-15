// 运营端五个数据页：门店标签库、本地门店数据、二批与内部往来、经营画像、财务信息；外加牛奶品牌字典、财务核实结果。
// 账本类页面的统计期 = 账本期末往前最近 WINDOW 个月（滚动）；只算收货城市在本城的行。
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { audit } from "../access/audit.ts";
import { canDoOps, canViewCity, type OpsAction } from "../access/policy.ts";
import { actorOf, deny, HttpError, notFound } from "../app.ts";
import type { Db } from "../db/client.ts";
import {
  brandGroup, checkin, city, customer, customerAlias, customerStore, district, finNote, ledgerLine, ledgerPeriod, milkBrand, monthUpdate,
  salesperson, signal, store, storeBrand, storeMonth, storeTagMonth,
} from "../db/schema/index.ts";
import { CONTACT_FIELDS } from "../domain/enums.ts";
import { maskStorePhone } from "../domain/store-phone.ts";
import { getSetting } from "../domain/settings.ts";
import { cat4Of, CAT4 } from "../ledger/lists.ts";
import { monthStates, STREAK_MONTHS } from "../ledger/flow.ts";
import { median, volTier } from "../ledger/profile.ts";
import { loadRules } from "../import/ledger.ts";
import { OFFSET_PAY } from "../ledger/format.ts";
import { mergeCustomers, mergedInto, unmerge } from "../ledger/merge.ts";
import { tagMonth } from "./areas.ts";
import { cityByCode } from "./geo.ts";

/** 账本类页面的统计期：期末往前几个月（演示值） */
export const WINDOW = 5;
/** 客户矩阵：非奶品类占采购额比例低于这个数，落在虚线下方（不叫“只买奶”：那是合作状态标签，按是否买辅料算） */
const MILK_ONLY_PCT = 10;
/** 财务走势线索（演示值）：末月低于 / 高于前几月平均的几倍、连续几个月没买算停买、前面至少几个月有供货才判断 */
const TREND = { down: 0.6, up: 1.4, stopMonths: 3, minMonths: 3 };
const dayNum = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86400000;
const r1 = (x: number) => Math.round(x * 10) / 10;
/** 区域：对上门店的取门店所在区，否则取客户的收货区；收货区只写到“示例市”这类市名的，算未填。区域分布表与客户矩阵悬浮共用 */
const areaOf = (storeDistrict: string | null | undefined, shipDistrict: string | null | undefined, cityName: string) =>
  storeDistrict || (shipDistrict && shipDistrict !== `${cityName}市` ? shipDistrict : null);
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);
export const monthsBack = (end: string, n: number) => {
  const out: string[] = [];
  let y = +end.slice(0, 4), m = +end.slice(5, 7);
  for (let i = 0; i < n; i++) { out.unshift(`${y}-${String(m).padStart(2, "0")}`); if (--m === 0) { m = 12; y--; } }
  return out;
};
const quant = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), i = (s.length - 1) * p, lo = Math.floor(i);
  return r1(s[lo]! + (s[Math.ceil(i)]! - s[lo]!) * (i - lo));
};

type Line = {
  customerId: number; kind: string; name: string; code: string; district: string | null; note: string | null; acct: string;
  date: string; month: string; category: string; product: string; unit: string | null; qty: number; amount: number; gp: number; pay: string | null;
};

export const dataRoutes = (db: Db) => async (app: FastifyInstance) => {
  async function cityFor(req: { query?: unknown; body?: unknown }, action: OpsAction | "fin.view" = "data.view", src: "query" | "body" = "query") {
    const q = z.object({ city: z.string() }).parse(src === "query" ? req.query : req.body);
    const c = await cityByCode(db, q.city);
    const a = actorOf(req as never);
    if (!(action === "fin.view" ? canViewCity(a, c.id) : canDoOps(a, action, c.id))) throw deny("只有本城运营能看");
    return { c, a };
  }

  /** 统计期与本城的账本行（不含剔除行） */
  async function ledger(c: { id: number; name: string }) {
    const [lp] = await db.select().from(ledgerPeriod).where(eq(ledgerPeriod.cityId, c.id));
    if (!lp) return { end: null, months: [] as string[], lines: [] as Line[], outAmt: 0 };
    const months = monthsBack(lp.periodEnd.slice(0, 7), WINDOW), ship = `${c.name}市`;
    const rows = await db.select({
      customerId: ledgerLine.customerId, kind: customer.kind, name: customer.canonicalName, code: customer.code, district: customer.shipDistrict,
      note: customer.note, acct: ledgerLine.ledgerAccount, date: ledgerLine.date, category: ledgerLine.category, product: ledgerLine.productName,
      unit: ledgerLine.unit, qty: ledgerLine.quantity, amount: ledgerLine.amount, gp: ledgerLine.grossProfit, pay: ledgerLine.payMethod,
    }).from(ledgerLine).innerJoin(customer, eq(customer.id, ledgerLine.customerId))
      .where(and(eq(ledgerLine.shipCity, ship), eq(customer.cityId, c.id), eq(ledgerLine.excluded, false), gte(ledgerLine.date, `${months[0]}-01`), lte(ledgerLine.date, lp.periodEnd)));
    const lines = rows.map((r) => ({ ...r, customerId: r.customerId!, month: r.date.slice(0, 7), qty: r.qty ?? 0, gp: r.gp ?? 0 }));
    // 本城账套发往外地的，不计入
    const [out] = await db.select({ v: sql<number>`coalesce(sum(${ledgerLine.amount}), 0)::float` }).from(ledgerLine)
      .where(and(eq(ledgerLine.ledgerAccount, c.name), ne(ledgerLine.shipCity, ship), eq(ledgerLine.excluded, false), gte(ledgerLine.date, `${months[0]}-01`), lte(ledgerLine.date, lp.periodEnd)));
    return { end: lp.periodEnd, months, lines, outAmt: out?.v ?? 0 };
  }
  const isTerm = (k: string) => k === "终端" || k === "终端·连锁账户";
  const sum = (ls: Line[]) => ls.reduce((s, l) => s + l.amount, 0);
  /** 品类：供货额占比、利润占比、毛利率（正向供货） */
  function mix(ls: Line[]) {
    const pos = ls.filter((l) => l.amount > 0), tot = sum(pos), gpTot = pos.reduce((s, l) => s + l.gp, 0);
    const by = new Map<string, Line[]>();
    for (const l of pos) by.set(l.category, [...(by.get(l.category) ?? []), l]);
    return [...by].map(([k, xs]) => {
      const amt = sum(xs), gp = xs.reduce((s, l) => s + l.gp, 0);
      return { k, amt, share: pct(amt, tot), gpShare: pct(gp, gpTot), margin: pct(gp, amt) };
    }).sort((a, b) => b.amt - a.amt);
  }
  /** 每个客户：月均用奶（箱，首单月起算）、订货天数等 */
  function perCustomer(ls: Line[], months: string[]) {
    const by = new Map<number, Line[]>();
    for (const l of ls) by.set(l.customerId, [...(by.get(l.customerId) ?? []), l]);
    return [...by].map(([id, xs]) => {
      const pos = xs.filter((l) => l.amount > 0);
      const first = pos.length ? pos.map((l) => l.month).sort()[0]! : months.at(-1)!;
      const span = months.length - Math.max(0, months.indexOf(first));
      const box = pos.filter((l) => l.category === "奶制品" && l.unit === "箱").reduce((s, l) => s + l.qty, 0);
      const has = (c: string) => pos.some((l) => cat4Of(l.category) === c);
      return { id, x: xs[0]!, pos, amt: sum(pos), box: box / span, mAmt: sum(pos) / span, milk: has("milk"), bean: pos.some((l) => l.category === "咖啡熟豆" || l.category === "咖啡生豆"), aux: has("aux") };
    });
  }

  // ───── 门店标签库：本城在库门店（全国连锁只列已合作的）、标签、品牌组；筛选在页面上做
  app.get("/api/ops/data/lib", async (req) => {
    const { c } = await cityFor(req);
    const month = await tagMonth(db, c.id);
    const ss = await db.select({ id: store.id, code: store.code, name: store.name, address: store.address, district: district.name, biz: store.bizType,
      scale: store.scale, first: store.firstSeenMonth, lng: store.lng, lat: store.lat })
      .from(store).leftJoin(district, eq(district.id, store.districtId))
      .where(and(eq(store.cityId, c.id), inArray(store.status, ["在营", "疑似关店"]), isNull(store.outsideCity))).orderBy(asc(store.id));
    const tags = month ? await db.select({ s: storeTagMonth.storeId, k: storeTagMonth.tagKey, v: storeTagMonth.value }).from(storeTagMonth)
      .innerJoin(store, eq(store.id, storeTagMonth.storeId)).where(and(eq(store.cityId, c.id), eq(storeTagMonth.month, month))) : [];
    const snaps = await db.selectDistinctOn([storeMonth.storeId], { s: storeMonth.storeId, tel: storeMonth.tel, hours: storeMonth.hours, photos: storeMonth.photoCount })
      .from(storeMonth).innerJoin(store, eq(store.id, storeMonth.storeId)).where(eq(store.cityId, c.id)).orderBy(storeMonth.storeId, desc(storeMonth.month));
    const snap = new Map(snaps.map((x) => [x.s, x]));
    const brands = await db.select({ s: storeBrand.storeId, g: storeBrand.brandGroupId }).from(storeBrand).innerJoin(store, eq(store.id, storeBrand.storeId))
      .where(and(eq(store.cityId, c.id), isNull(storeBrand.validTo)));
    const bOf = new Map(brands.map((b) => [b.s, b.g]));
    const groups = await db.select({ id: brandGroup.id, name: brandGroup.name }).from(brandGroup).where(eq(brandGroup.cityId, c.id));
    // 新开 ≤45 天：要有过一次月度重采（第一次采集的月份不算新开）
    const [mu] = await db.select({ m: sql<string | null>`min(${monthUpdate.month})` }).from(monthUpdate).where(eq(monthUpdate.cityId, c.id));
    const [first] = await db.select({ m: sql<string | null>`min(${storeMonth.month})` }).from(storeMonth).innerJoin(store, eq(store.id, storeMonth.storeId)).where(eq(store.cityId, c.id));
    const now = new Date(Date.now() - 45 * 86400_000).toISOString().slice(0, 7);
    const SCALE: Record<string, string> = { 单店: "single", 本地多店: "local_brand", 中央厨房: "central_kitchen", 全国连锁: "chain" };
    const byStore = new Map<number, string[]>();
    for (const t of tags) {
      const ks = byStore.get(t.s) ?? [];
      if (t.k === "coop") ks.push(t.v as string);
      else if (t.k === "vol") ks.push((t.v as { tier: string }).tier);
      else ks.push(t.k);
      byStore.set(t.s, ks);
    }
    const out = [];
    for (const s of ss) {
      const ks = byStore.get(s.id) ?? [];
      const coop = ks.some((k) => k.startsWith("coop_") && k !== "coop_brand");
      if (s.scale === "全国连锁" && !coop && !ks.includes("past_coop")) continue;
      if (s.biz) ks.push(`biz_${s.biz}`);
      ks.push(SCALE[s.scale] ?? "single");
      const sn = snap.get(s.id);
      if (sn?.tel) ks.push("phone");
      if (sn?.tel && sn.hours && sn.photos > 0) ks.push("info_full");
      if (mu?.m && first?.m && s.first > first.m && s.first >= now) ks.push("new_open");
      out.push({ code: s.code, name: s.name, address: s.address, district: s.district, lng: s.lng, lat: s.lat, tags: ks, brand: bOf.get(s.id) ?? null, tel: maskStorePhone(sn?.tel ?? null) });
    }
    return { month, newOpenReady: !!mu?.m, stores: out, brands: groups };
  });

  // ───── 本地门店数据：销售跑店填的拜访清单汇总（不含联系方式）
  app.get("/api/ops/data/local", async (req) => {
    const { c } = await cityFor(req);
    const rows = await db.select({ s: store.id, code: store.code, name: store.name, district: district.name, lng: store.lng, lat: store.lat,
      t: checkin.serverTime, result: checkin.result, answers: checkin.answers, sp: salesperson.code, spName: salesperson.name })
      .from(checkin).innerJoin(store, eq(store.id, checkin.storeId)).leftJoin(district, eq(district.id, store.districtId))
      .leftJoin(salesperson, eq(salesperson.id, checkin.salespersonId))
      .where(and(eq(store.cityId, c.id), ne(checkin.reviewStatus, "驳回"))).orderBy(desc(checkin.serverTime));
    const month = await tagMonth(db, c.id);
    const coop = new Map(month ? (await db.select({ s: storeTagMonth.storeId, v: storeTagMonth.value }).from(storeTagMonth).innerJoin(store, eq(store.id, storeTagMonth.storeId))
      .where(and(eq(store.cityId, c.id), eq(storeTagMonth.month, month), eq(storeTagMonth.tagKey, "coop")))).map((x) => [x.s, x.v as string]) : []);
    const PROFILE = ["milk", "vol", "src"], hidden = new Set<string>(CONTACT_FIELDS);
    const filled = (v: unknown) => Array.isArray(v) ? v.length > 0 : !!(v && String(v).trim());
    const by = new Map<number, { code: string; name: string; district: string | null; lng: number; lat: number; t: Date; result: string | null; sp: string | null; spName: string | null; n: number; f: Record<string, unknown> }>();
    for (const r of rows) {
      const a = (r.answers ?? {}) as Record<string, unknown>;
      let p = by.get(r.s);
      if (!p) {
        p = { code: r.code, name: r.name, district: r.district, lng: r.lng, lat: r.lat, t: r.t, result: r.result, sp: r.sp, spName: r.spName, n: 0, f: {} };
        for (const [k, v] of Object.entries(a)) if (!hidden.has(k) && !PROFILE.includes(k)) p.f[k] = v; // 需求等取最近一次
        by.set(r.s, p);
      }
      p.n++;
      for (const k of PROFILE) if (!filled(p.f[k]) && filled(a[k])) p.f[k] = a[k]; // 档案项取最近一次填了的
    }
    const now = Date.now();
    const profiles = [...by].filter(([, p]) => p.result !== "closed").map(([id, p]) => ({ ...p, coop: coop.get(id) ?? null, days: Math.max(0, Math.floor((now - p.t.getTime()) / 86400_000)) }));
    const people = await db.select({ code: salesperson.code, name: salesperson.name }).from(salesperson).where(and(eq(salesperson.cityId, c.id), ne(salesperson.status, "已删除"))).orderBy(salesperson.code);
    const milks = await db.select({ id: milkBrand.id, name: milkBrand.name, isDefault: milkBrand.isDefault }).from(milkBrand).where(and(eq(milkBrand.cityId, c.id), isNull(milkBrand.deletedAt))).orderBy(milkBrand.sort, milkBrand.id);
    return { profiles, people, milks };
  });

  // ───── 二批与内部往来
  app.get("/api/ops/data/resale", async (req) => {
    const { c } = await cityFor(req);
    const { end, months, lines, outAmt } = await ledger(c);
    const K = ["终端", "二批", "内部往来"] as const;
    const group = (l: Line) => (isTerm(l.kind) ? "终端" : l.kind);
    const total = sum(lines);
    const split = K.map((k) => { const xs = lines.filter((l) => group(l) === k); return { k, n: new Set(xs.map((l) => l.customerId)).size, amt: sum(xs), share: pct(sum(xs), total) }; });
    const byMonth = months.map((m) => ({ m, ...Object.fromEntries(K.map((k) => [k, sum(lines.filter((l) => l.month === m && group(l) === k))])) }));
    const term = lines.filter((l) => isTerm(l.kind));
    const list = (kind: string) => {
      const by = new Map<number, Line[]>();
      for (const l of lines.filter((x) => x.kind === kind)) by.set(l.customerId, [...(by.get(l.customerId) ?? []), l]);
      return [...by.values()].map((xs) => {
        const amt = sum(xs), gp = xs.reduce((s, l) => s + l.gp, 0), m = mix(xs);
        const prod = new Map<string, number>();
        for (const l of xs.filter((x) => x.amount > 0)) prod.set(l.product, (prod.get(l.product) ?? 0) + l.amount);
        return { name: xs[0]!.name, acct: [...new Set(xs.map((l) => l.acct))].join("、"), amt, gp, cat: m.slice(0, 3).map((x) => x.k),
          top: [...prod].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([p]) => p), note: xs.some((l) => l.pay === OFFSET_PAY) ? `结算方式为${OFFSET_PAY}` : xs[0]!.note ?? "" };
      }).sort((a, b) => b.amt - a.amt);
    };
    const milk = mix(term).find((m) => m.k === "奶制品");
    return {
      end, months, total, split, byMonth, outAmt,
      termRefund: sum(term.filter((l) => l.amount < 0)), termPos: sum(term.filter((l) => l.amount > 0)),
      resaleMix: mix(lines.filter((l) => l.kind === "二批")), milkMargin: milk?.margin ?? null,
      resale: list("二批"), internal: list("内部往来"),
    };
  });

  // ───── 经营画像：终端客户买什么
  app.get("/api/ops/data/biz", async (req) => {
    const { c } = await cityFor(req);
    const { end, months, lines } = await ledger(c);
    const term = lines.filter((l) => isTerm(l.kind));
    const cs = perCustomer(term, months).filter((x) => x.amt > 0);
    const boxes = cs.filter((x) => x.box > 0).map((x) => x.box);
    const q = boxes.length ? { p25: quant(boxes, 0.25), p50: quant(boxes, 0.5), p75: quant(boxes, 0.75), p90: quant(boxes, 0.9) } : null;
    // 分业态：对上高德门店的客户，业态取门店的高德类型
    const links = cs.length ? await db.select({ c: customerStore.customerId, biz: store.bizType, district: district.name }).from(customerStore).innerJoin(store, eq(store.id, customerStore.storeId))
      .leftJoin(district, eq(district.id, store.districtId))
      .where(and(isNull(customerStore.validTo), inArray(customerStore.customerId, cs.map((x) => x.id)))) : [];
    const bizOf = new Map(links.map((l) => [l.c, l.biz]));
    const BIZN: Record<string, string> = { coffee: "咖啡", tea: "茶饮", bakery: "烘焙甜品" };
    const byBiz = ["咖啡", "茶饮", "烘焙甜品", "其他业态"].map((k) => {
      const xs = cs.filter((x) => bizOf.has(x.id) && (BIZN[bizOf.get(x.id) ?? ""] ?? "其他业态") === k);
      return { k, n: xs.length, milk: pct(xs.filter((x) => x.milk).length, xs.length), bean: pct(xs.filter((x) => x.bean).length, xs.length), aux: pct(xs.filter((x) => x.aux).length, xs.length) };
    }).filter((x) => x.n);
    // 信号：最新一个月（与本周计划、标签同一份）
    const ids = cs.map((x) => x.id);
    const sm = end?.slice(0, 7);
    const sig = ids.length && sm ? await db.select({ c: signal.customerId, kind: signal.kind }).from(signal).where(and(eq(signal.month, sm), inArray(signal.customerId, ids))) : [];
    const has = (id: number, k: string) => sig.some((s) => s.c === id && s.kind === k);
    const stableDays = (await getSetting(db, "stable_days")).value;
    const days = (x: (typeof cs)[number]) => new Set(x.pos.map((l) => l.date)).size;
    const warn = cs.filter((x) => has(x.id, "断档")).length, drop = cs.filter((x) => has(x.id, "用量下滑") && !has(x.id, "断档")).length;
    const boost = cs.filter((x) => has(x.id, "增强") && !has(x.id, "断档") && !has(x.id, "用量下滑")).length;
    const multi = cs.filter((x) => x.milk && x.aux), only = cs.filter((x) => x.milk && !x.aux);
    // 区域分布：区域与客户矩阵悬浮同一个（areaOf）；保供预警、用量下滑与上面的口径相同
    const storeDis = new Map(links.map((l) => [l.c, l.district]));
    const disOf = new Map(cs.map((x) => [x.id, areaOf(storeDis.get(x.id), x.x.district, c.name) ?? "未填区域"]));
    const termPos = sum(term.filter((l) => l.amount > 0));
    const byDistrict = [...new Set(cs.map((x) => disOf.get(x.id) ?? "未填区域"))].map((k) => {
      const xs = cs.filter((x) => (disOf.get(x.id) ?? "未填区域") === k), amt = xs.reduce((s, x) => s + x.amt, 0);
      return { k, n: xs.length, amt, share: pct(amt, termPos), warn: xs.filter((x) => has(x.id, "断档")).length,
        drop: xs.filter((x) => has(x.id, "用量下滑") && !has(x.id, "断档")).length };
    }).sort((a, b) => b.amt - a.amt);
    const milk = mix(term).find((m) => m.k === "奶制品");
    return {
      end, months, termPos, nCust: cs.length, mix: mix(term), byDistrict,
      milk: milk ? { share: milk.share, margin: milk.margin } : null, q, nBox: boxes.length,
      nMilk: cs.filter((x) => x.milk).length, nMilkOnly: only.length, nBean: cs.filter((x) => x.bean).length, nAux: cs.filter((x) => x.aux).length,
      byBiz, nBizMatched: byBiz.reduce((s, x) => s + x.n, 0),
      stable: cs.filter((x) => days(x) >= stableDays).length, warn, drop, boost,
      medBox: q?.p50 ?? null, medAmtMulti: median(multi.map((x) => x.mAmt)), medAmtMilkOnly: median(only.map((x) => x.mAmt)),
    };
  });

  // ───── 经营画像两张图：逐月客户状态（桑基图）、用奶与辅料（客户矩阵）。门店名优先取对上的门店，没对上的用客户名
  app.get("/api/ops/data/biz/flow", async (req) => {
    const { c } = await cityFor(req);
    const [lp] = await db.select().from(ledgerPeriod).where(eq(ledgerPeriod.cityId, c.id));
    if (!lp) return { end: null, months: [] as string[], medBox: null, customers: [] };
    const ship = `${c.name}市`;
    const rows = await db.select({
      id: ledgerLine.customerId, kind: customer.kind, name: customer.canonicalName, code: customer.code, district: customer.shipDistrict,
      date: ledgerLine.date, category: ledgerLine.category, unit: ledgerLine.unit, qty: ledgerLine.quantity, amount: ledgerLine.amount, shipCity: ledgerLine.shipCity,
    }).from(ledgerLine).innerJoin(customer, eq(customer.id, ledgerLine.customerId))
      .where(and(eq(ledgerLine.excluded, false), lte(ledgerLine.date, lp.periodEnd),
        inArray(ledgerLine.customerId, db.select({ id: ledgerLine.customerId }).from(ledgerLine).where(and(eq(ledgerLine.shipCity, ship), eq(customer.cityId, c.id), eq(ledgerLine.excluded, false))))));
    // 状态按客户的全部订单算，和本周计划的信号同一份；金额和名单只算收货在本城的
    const term = rows.filter((r) => isTerm(r.kind) && r.id != null), local = term.filter((r) => r.shipCity === ship);
    if (!local.length) return { end: lp.periodEnd, streak: STREAK_MONTHS, months: [] as string[], medBox: null, customers: [] };
    const first = local.map((r) => r.date.slice(0, 7)).sort()[0]!, last = lp.periodEnd.slice(0, 7);
    const months = monthsBack(last, (+last.slice(0, 4) - +first.slice(0, 4)) * 12 + +last.slice(5) - +first.slice(5) + 1);
    const { rules } = await loadRules(db);
    const by = new Map<number, typeof term>();
    for (const r of term) by.set(r.id!, [...(by.get(r.id!) ?? []), r]);
    // 矩阵沿用本页的统计期和月均算法（perCustomer），中位数与“月均用奶中位数”卡片同一个
    const { months: win, lines } = await ledger(c);
    const pc = new Map(perCustomer(lines.filter((l) => isTerm(l.kind)), win).filter((x) => x.amt > 0).map((x) => [x.id, x]));
    const ids = [...by.keys()];
    const links = await db.select({ c: customerStore.customerId, code: store.code, name: store.name, biz: store.bizType, district: district.name })
      .from(customerStore).innerJoin(store, eq(store.id, customerStore.storeId)).leftJoin(district, eq(district.id, store.districtId))
      .where(and(isNull(customerStore.validTo), inArray(customerStore.customerId, ids), sql`(${customerStore.storeId} is null or ${store.id} is not null)`));
    const link = new Map(links.map((l) => [l.c, l]));
    const BIZN: Record<string, string> = { coffee: "咖啡", tea: "茶饮", bakery: "烘焙甜品" };
    const customers = [...by].flatMap(([id, xs]) => {
      const flow = xs.map((r) => ({ date: r.date, month: r.date.slice(0, 7), amount: r.amount, category: r.category, unit: r.unit, quantity: r.qty ?? 0, excludeReason: null }));
      const pos = xs.filter((r) => r.shipCity === ship && r.amount > 0).map((r) => ({ date: r.date, month: r.date.slice(0, 7), amount: r.amount }));
      if (!pos.length) return [];
      const l = link.get(id), x = pc.get(id);
      const milkAmt = x ? sum(x.pos.filter((p) => cat4Of(p.category) === "milk")) : 0;
      const nonMilk = x && x.box > 0 ? r1(((x.amt - milkAmt) / x.amt) * 100) : null;
      return [{
        code: xs[0]!.code, name: l?.name ?? xs[0]!.name, district: areaOf(l?.district, xs[0]!.district, c.name), biz: l ? BIZN[l.biz ?? ""] ?? "其他业态" : null, store: l?.code ?? null,
        states: monthStates(flow as never, months, lp.periodEnd, rules),
        amounts: months.map((m) => pos.filter((r) => r.month === m).reduce((s, r) => s + r.amount, 0)),
        last: pos.map((r) => r.date).sort().at(-1)!,
        box: x && x.box > 0 ? r1(x.box) : null, nonMilk, mAmt: x ? Math.round(x.mAmt) : null, milkOnly: nonMilk != null && nonMilk < MILK_ONLY_PCT,
      }];
    });
    const boxes = [...pc.values()].filter((x) => x.box > 0).map((x) => x.box);
    return { end: lp.periodEnd, streak: STREAK_MONTHS, months, medBox: quant(boxes, 0.5), customers };
  });

  // ───── 财务信息：每家终端客户买了什么
  app.get("/api/ops/data/fin", async (req) => {
    const { c } = await cityFor(req, "fin.view");
    const { end, months, lines } = await ledger(c);
    const term = lines.filter((l) => isTerm(l.kind));
    const ids = [...new Set(term.map((l) => l.customerId))];
    if (!end || !ids.length) return { end, months, cats: CAT4, rows: [], brands: [] };
    const stableDays = (await getSetting(db, "stable_days")).value;
    const sig = await db.select({ c: signal.customerId, kind: signal.kind, value: signal.value }).from(signal).where(and(eq(signal.month, end.slice(0, 7)), inArray(signal.customerId, ids)));
    const aliases = await db.select({ c: customerAlias.customerId, n: customerAlias.rawName }).from(customerAlias).where(inArray(customerAlias.customerId, ids));
    const links = await db.select({ c: customerStore.customerId, verdict: customerStore.verdict, by: customerStore.judgedBy, sid: store.id, code: store.code, name: store.name, status: store.status, brand: storeBrand.brandGroupId })
      .from(customerStore).leftJoin(store, and(eq(store.id, customerStore.storeId), eq(store.cityId, c.id))).leftJoin(storeBrand, and(eq(storeBrand.storeId, store.id), isNull(storeBrand.validTo)))
      .where(and(isNull(customerStore.validTo), inArray(customerStore.customerId, ids), sql`(${customerStore.storeId} is null or ${store.id} is not null)`));
    const notes = new Map((await db.select().from(finNote).where(inArray(finNote.customerId, ids))).map((n) => [n.customerId, n.note]));
    const merges = await mergedInto(db, ids);
    const cat = (ls: Line[]) => CAT4.map((k) => Math.round(ls.filter((l) => l.amount > 0 && cat4Of(l.category) === k).reduce((s, l) => s + l.amount, 0)));
    const rows = ids.map((id) => {
      const xs = term.filter((l) => l.customerId === id), pos = xs.filter((l) => l.amount > 0), x = xs[0]!;
      const dates = [...new Set(pos.map((l) => l.date))].sort();
      const mon = months.map((m) => cat(xs.filter((l) => l.month === m)));
      const first = dates[0] ?? null, last = dates.at(-1) ?? null;
      const span = first ? months.length - Math.max(0, months.indexOf(first.slice(0, 7))) : months.length;
      const box = pos.filter((l) => l.category === "奶制品" && l.unit === "箱").reduce((s, l) => s + l.qty, 0) / span;
      const fl: string[] = [];
      const s = sig.filter((g) => g.c === id);
      const w = s.find((g) => g.kind === "断档");
      if (w) fl.push("warn");
      if (s.some((g) => g.kind === "用量下滑")) fl.push("drop");
      if (s.some((g) => g.kind === "增强")) fl.push("boost");
      if (dates.length >= stableDays) fl.push("stable");
      if (x.kind === "终端·连锁账户") fl.push("chain");
      const ln = links.filter((l) => l.c === id);
      const st = ln.find((l) => l.code);
      // 走势线索（推测，只作提示）：末月比前几月、品类增减、高德状态
      const clues: [number, string][] = [];
      const tot = mon.map((m) => m.reduce((a, b) => a + b, 0)), prev = tot.slice(0, -1).filter((v) => v > 0);
      const avg = prev.length ? prev.reduce((a, b) => a + b, 0) / prev.length : 0, lastM = tot.at(-1)!;
      if (prev.length >= TREND.minMonths && avg > 0 && lastM < avg * TREND.down) clues.push([-1, `末月供货下降：${+months.at(-1)!.slice(5)} 月 ¥${lastM.toLocaleString()}，前几月平均 ¥${Math.round(avg).toLocaleString()}`]);
      if (prev.length >= TREND.minMonths && avg > 0 && lastM > avg * TREND.up) clues.push([1, `末月供货上升：${+months.at(-1)!.slice(5)} 月 ¥${lastM.toLocaleString()}，前几月平均 ¥${Math.round(avg).toLocaleString()}`]);
      CAT4.forEach((k, i) => {
        const n = ["牛奶", "咖啡", "辅料", "其他"][i];
        const before = mon.slice(0, -TREND.stopMonths).some((m) => m[i]! > 0), recent = mon.slice(-TREND.stopMonths).some((m) => m[i]! > 0);
        if (k !== "other" && before && !recent) clues.push([-1, `停买${n}：近 ${TREND.stopMonths} 个月没有${n}`]);
        if (k !== "other" && !mon.slice(0, -1).some((m) => m[i]! > 0) && mon.at(-1)![i]! > 0 && prev.length) clues.push([1, `新增${n}：${+months.at(-1)!.slice(5)} 月第一次买${n}`]);
      });
      if (st && st.status !== "在营") clues.push([-1, `高德：门店${st.status}`]);
      return {
        key: x.code, name: x.name, district: x.district, acct: [...new Set(xs.map((l) => l.acct))].join("、"),
        alias: [...new Set([...aliases.filter((a) => a.c === id).map((a) => a.n), ...merges.filter((m) => m.into === id).flatMap((m) => m.aliases)])].filter((n) => n !== x.name),
        // 已归类 = 对上了门店库里的门店（连锁账户也算）；合并进来的客户可以拆开
        cls: !!st || x.kind === "终端·连锁账户", mergeable: x.kind === "终端",
        merged: merges.filter((m) => m.into === id).map((m) => ({ id: m.id, code: m.code, name: m.name })),
        amt: Math.round(pos.reduce((a, l) => a + l.amount, 0)), refund: Math.round(xs.filter((l) => l.amount < 0).reduce((a, l) => a + l.amount, 0)),
        cat: cat(xs), mon, days: dates.length, first, last, gap: last ? dayNum(end) - dayNum(last) : null,
        iv: dates.length >= stableDays ? r1((dayNum(last!) - dayNum(first!)) / (dates.length - 1)) : null, milkBox: r1(box),
        gapWarn: (w?.value as { gap?: number } | null)?.gap ?? null, fl, clues,
        store: st ? { code: st.code!, name: st.name!, auto: st.by !== "人工" } : null, match: ln[0]?.verdict ?? null,
        brand: st?.brand ?? null, note: notes.get(id) ?? null,
      };
    });
    // 品牌：本城 ≥2 家已供应门店同属一个品牌组；连锁账户单列
    const gIds = [...new Set(rows.map((r) => r.brand).filter((g): g is number => g != null))];
    const gs = gIds.length ? await db.select({ id: brandGroup.id, name: brandGroup.name, n: sql<number>`(select count(*)::int from store_brand sb join store s on s.id = sb.store_id where sb.brand_group_id = "brand_group"."id" and sb.valid_to is null and s.status in ('在营','疑似关店'))` })
      .from(brandGroup).where(inArray(brandGroup.id, gIds)) : [];
    const brands: { name: string; kind: string; stores: number | null; members: string[] }[] = [];
    for (const g of gs) {
      const ms = rows.filter((r) => r.brand === g.id && !r.fl.includes("chain"));
      if (ms.length >= 2) brands.push({ name: g.name, kind: "本地品牌", stores: g.n, members: ms.map((r) => r.key) });
    }
    for (const r of rows.filter((x) => x.fl.includes("chain"))) brands.push({ name: r.name, kind: "连锁账户", stores: null, members: [r.key] });
    const inBrand = new Set(brands.flatMap((b) => b.members));
    return { end, months, cats: CAT4, rows: rows.filter((r) => r.amt > 0).map((r) => ({ ...r, inBrand: inBrand.has(r.key) })), brands };
  });

  // ───── 财务核实结果（选填；null = 清掉）
  app.put("/api/ops/fin-notes/:code", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const b = z.object({ note: z.string().nullable() }).parse(req.body);
    const [cu] = await db.select().from(customer).where(eq(customer.code, code));
    if (!cu) throw notFound("没有这个客户");
    const a = actorOf(req);
    if (!canDoOps(a, "fin.note", cu.cityId)) throw deny();
    const [old] = await db.select().from(finNote).where(eq(finNote.customerId, cu.id));
    if (b.note) {
      await db.insert(finNote).values({ customerId: cu.id, note: b.note, updatedBy: a.userId }).onConflictDoUpdate({ target: finNote.customerId, set: { note: b.note, updatedBy: a.userId, updatedAt: new Date() } })
        .catch(() => { throw new HttpError(400, "bad_request", "核实结果不在选项里"); });
    } else await db.delete(finNote).where(eq(finNote.customerId, cu.id));
    await audit(db, a, { table: "fin_note", rowId: cu.id, action: b.note ? (old ? "update" : "insert") : "delete", before: old ?? null, after: b.note ? { note: b.note } : null });
    return { ok: true };
  });

  // ───── 客户合并：未归类合并成一张、并入已归类；拆开
  app.post("/api/ops/customers/merge", async (req) => {
    const { c, a } = await cityFor(req, "match.edit", "body");
    const b = z.object({ from: z.array(z.string()).min(1).max(50), into: z.string() }).parse(req.body);
    const r = await db.transaction((t) => mergeCustomers(t as unknown as Db, a, c.id, b.from, b.into));
    await audit(db, a, { table: "customer_merge", cityId: c.id, rowId: r.into, action: "insert", after: r, note: `合并 ${r.merged.length} 个客户` });
    return r;
  });
  app.post("/api/ops/customer-merges/:id/undo", async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const a = actorOf(req);
    if (a.role !== "city_ops" && a.role !== "hq_admin") throw deny();
    const r = await db.transaction((t) => unmerge(t as unknown as Db, a, id));
    await audit(db, a, { table: "customer_merge", rowId: id, action: "update", note: "拆开合并", after: r });
    return r;
  });

  // ───── 牛奶品牌字典：所有登录的人都能读（销售拜访清单要用）；运营能加、能删非默认的
  app.get("/api/milk-brands", async (req) => {
    const a = actorOf(req);
    const q = z.object({ city: z.string().optional() }).parse(req.query);
    const [c] = q.city ? [await cityByCode(db, q.city)] : a.cityIds.length === 1
      ? await db.select({ id: city.id }).from(city).where(eq(city.id, a.cityIds[0]!)) : [];
    if (!c) throw new HttpError(400, "bad_request", "请选择城市");
    if (!canViewCity(a, c.id)) throw deny();
    return db.select({ id: milkBrand.id, name: milkBrand.name, isDefault: milkBrand.isDefault }).from(milkBrand).where(and(eq(milkBrand.cityId, c.id), isNull(milkBrand.deletedAt))).orderBy(milkBrand.sort, milkBrand.id);
  });
  app.post("/api/ops/milk-brands", async (req) => {
    const { c, a } = await cityFor(req, "milk_brand.edit", "body");
    const { name } = z.object({ name: z.string().trim().min(1).max(20) }).parse(req.body);
    const all = await db.select().from(milkBrand).where(eq(milkBrand.cityId, c.id));
    const same = all.find((m) => m.name.toLowerCase() === name.toLowerCase());
    if (same && !same.deletedAt) throw new HttpError(409, "conflict", "品牌已存在");
    const [row] = same
      ? await db.update(milkBrand).set({ deletedAt: null }).where(and(eq(milkBrand.id, same.id), eq(milkBrand.cityId, c.id))).returning()
      : await db.insert(milkBrand).values({ cityId: c.id, name, sort: Math.max(0, ...all.map((m) => m.sort)) + 1, createdBy: a.userId }).returning();
    await audit(db, a, { table: "milk_brand", rowId: row!.id, action: same ? "update" : "insert", after: { name } });
    return { id: row!.id, name: row!.name, isDefault: row!.isDefault };
  });
  app.delete("/api/ops/milk-brands/:id", async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const q = z.object({ city: z.string() }).parse(req.query);
    const c = await cityByCode(db, q.city);
    const a = actorOf(req);
    if (!canDoOps(a, "milk_brand.edit", c.id)) throw deny();
    const [m] = await db.select().from(milkBrand).where(and(eq(milkBrand.id, id), eq(milkBrand.cityId, c.id)));
    if (!m || m.deletedAt) throw notFound("没有这个品牌");
    if (m.isDefault) throw new HttpError(409, "conflict", "默认品牌不能删");
    await db.update(milkBrand).set({ deletedAt: new Date() }).where(and(eq(milkBrand.id, id), eq(milkBrand.cityId, c.id)));
    await audit(db, a, { table: "milk_brand", rowId: id, action: "update", before: { name: m.name }, note: "删除（已填过的记录保留原文）" });
    return { ok: true };
  });
};
