import { type CleanCustomer, type CleanRow, isTerminal } from "./clean.ts";
import { type Cat4, cat4Of } from "./lists.ts";

/**
 * 终端客户画像与信号。
 * 只用正向供货行；用量按“首单月到最后一个月”的月均计，新客不被稀释。
 * 比较阈值用未四舍五入的值。
 */
export type Rules = {
  stableDays: number; warnGapMult: number; warnMinGapDays: number;
  dropRatio: number; boostRatio: number; boostMinDays: number; lapsedDays: number;
};

export type Profile = {
  key: string;
  amt: number; // 正向供货合计
  refund: number; // 退款售后（负数）
  days: number; // 订货日数
  first: string; last: string; // 首单日、最后订货日
  iv: number | null; // 平均订货间隔（≥ stableDays 个订货日才算）
  gap: number; // 距期末的天数
  milkBox: number; // 月均用奶箱数
  mb: number[]; // 逐月奶箱数（截断取整）
  mAmt: number; auxAmt: number; milkAmt: number; beanAmt: number;
  stable: boolean; warn: boolean; drop: boolean; boost: boolean; lapsed: boolean;
  dropInfo?: { month: string; box: number; prior: number; ratio: number };
};

/** 用量下滑：前面至少几个月有用奶才判断（演示值） */
const DROP_MIN_MONTHS = 3;
const dayNum = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;

export function median(xs: number[]) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

type ProfileLine = Pick<CleanRow, "excludeReason" | "amount" | "category" | "unit" | "month" | "quantity" | "date">;

/** 单个客户的画像；months 是全量账本的月份（各城同一套），end 是期末 */
export function profileOf(key: string, rows: ProfileLine[], months: string[], end: string, rules: Rules): Profile | null {
  const live = rows.filter((r) => !r.excludeReason);
  const pos = live.filter((r) => r.amount > 0);
  if (!pos.length) return null;
  const milk = pos.filter((r) => r.category === "奶制品");
  const mb = months.map((m) => Math.trunc(milk.filter((r) => r.unit === "箱" && r.month === m).reduce((s, r) => s + r.quantity, 0)));
  const firstMonth = pos.reduce((a, r) => (r.month < a ? r.month : a), pos[0]!.month);
  const span = months.length - months.indexOf(firstMonth);
  const dates = [...new Set(pos.map((r) => r.date))].sort();
  const sum = (rs: ProfileLine[]) => rs.reduce((s, r) => s + r.amount, 0);
  const iv = dates.length >= rules.stableDays ? (dayNum(dates.at(-1)!) - dayNum(dates[0]!)) / (dates.length - 1) : null;
  const gap = dayNum(end) - dayNum(dates.at(-1)!);
  const amt = sum(pos);
  const stable = dates.length >= rules.stableDays;
  const prev = mb.slice(0, -1).filter((v) => v);
  const prior = prev.length ? prev.reduce((a, b) => a + b, 0) / prev.length : 0;
  const lastBox = mb.at(-1)!;
  const drop = prev.length >= DROP_MIN_MONTHS && lastBox > 0 && lastBox <= prior * (1 - rules.dropRatio);
  return {
    key, amt, refund: sum(live.filter((r) => r.amount < 0)), days: dates.length, first: dates[0]!, last: dates.at(-1)!,
    iv, gap, mb, milkBox: mb.reduce((a, b) => a + b, 0) / span, mAmt: amt / span,
    auxAmt: sum(pos.filter((r) => r.category === "辅料")), milkAmt: sum(milk),
    beanAmt: sum(pos.filter((r) => r.category === "咖啡熟豆")),
    stable, drop,
    warn: stable && iv != null && gap > rules.warnGapMult * iv && gap > rules.warnMinGapDays,
    boost: false, // 要先有同城中位数，见 applyBoost
    lapsed: gap > rules.lapsedDays,
    dropInfo: drop ? { month: months.at(-1)!, box: lastBox, prior, ratio: 1 - lastBox / prior } : undefined,
  };
}

/**
 * 予以增强：月均用奶 < 同城终端客户中位数 × boostRatio，订货 ≥ boostMinDays 天，且不在 ①（断档、下滑）。
 * “同城”按客户挂靠的城市；中位数只算买过奶（按箱）的客户。
 */
export function applyBoost(ps: Profile[], rules: Rules) {
  const med = median(ps.filter((p) => p.milkBox > 0).map((p) => p.milkBox));
  for (const p of ps) {
    p.boost = med != null && p.milkBox > 0 && p.milkBox < med * rules.boostRatio && p.days >= rules.boostMinDays && !p.warn && !p.drop;
  }
  return med;
}

/** 某客户某月汇总，只算正向供货；退款另记 */
export function monthRows(rows: ProfileLine[]) {
  const by = new Map<string, {
    milkBox: number; amt: Record<Cat4, number>; refund: number; dates: Set<string>; last: string;
  }>();
  for (const r of rows) {
    if (r.excludeReason) continue;
    const m = by.get(r.month) ?? { milkBox: 0, amt: { milk: 0, coffee: 0, aux: 0, other: 0 }, refund: 0, dates: new Set(), last: "" };
    if (r.amount > 0) {
      m.amt[cat4Of(r.category)] += r.amount;
      if (r.category === "奶制品" && r.unit === "箱") m.milkBox += r.quantity;
      m.dates.add(r.date);
      if (r.date > m.last) m.last = r.date;
    } else if (r.amount < 0) m.refund += r.amount;
    by.set(r.month, m);
  }
  return by;
}

const mmdd = (d: string) => d.slice(5);
const fix1 = (x: number) => (Math.round(x * 10) / 10).toString();

/** 信号的理由文案 */
export function reasons(p: Profile, cityName: string, med: number | null) {
  const out: { kind: "断档" | "用量下滑" | "增强"; value: Record<string, unknown>; reason: string }[] = [];
  if (p.warn) {
    out.push({ kind: "断档", value: { gap: p.gap, iv: p.iv, last: p.last },
      reason: `已断 ${p.gap} 天：此前平均 ${fix1(p.iv!)} 天订一次，最后一次 ${mmdd(p.last)}` });
  }
  if (p.drop && p.dropInfo) {
    const d = p.dropInfo;
    out.push({ kind: "用量下滑", value: d,
      reason: `用量下滑：${Number(d.month.slice(5))} 月 ${d.box} 箱，比此前月均 ${d.prior.toFixed(1)} 箱降 ${Math.round(d.ratio * 100)}%` });
  }
  if (p.boost) {
    out.push({ kind: "增强", value: { milkBox: p.milkBox, median: med },
      reason: `月均用奶 ${fix1(p.milkBox)} 箱，明显低于${cityName}中位 ${fix1(med!)} 箱，仍在正常订货` });
  }
  return out;
}

/** 用奶量档位（全系统一套） */
export function volTier(box: number, tiers: number[]) {
  const [s, m, l] = tiers as [number, number, number];
  return box <= s ? "vol_s" : box <= m ? "vol_m" : box <= l ? "vol_l" : "vol_xl";
}

export const terminalCustomers = (cs: Iterable<CleanCustomer>) => [...cs].filter((c) => isTerminal(c.kind));
