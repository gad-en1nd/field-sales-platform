import type { CleanRow } from "./clean.ts";
import { profileOf, type Rules } from "./profile.ts";

/**
 * 逐月客户状态（经营画像桑基图）。保供预警（断档）、用量下滑沿用 profileOf，截至该月月末重算，结果应与同月的 signal 表一致。
 * 优先级：断档 > 用量下滑 > 其余。连续订货 = 近 STREAK_MONTHS 个月每月都有订货；偶发订货 = 当月有订货但期间有断月；
 * 未订货 = 当月没订货也没到断档；尚未合作 = 首单在该月之后。
 * 不叫“稳定订货”：那是全系统已有的标签（按订货日数算），这里是另一回事。账本不足这么多个月的月份不会有连续订货。
 */
/** 连续几个月有订货算“连续订货”（演示值） */
export const STREAK_MONTHS = 2;
export const FLOW_STATES = ["连续订货", "用量下滑", "断档", "偶发订货", "未订货", "尚未合作"] as const;
export type FlowState = (typeof FLOW_STATES)[number];
export type FlowRow = Pick<CleanRow, "date" | "month" | "amount" | "category" | "unit" | "quantity" | "excludeReason">;

const monthEnd = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);

export function monthStates(rows: FlowRow[], months: string[], end: string, rules: Rules): FlowState[] {
  const pos = rows.filter((r) => !r.excludeReason && r.amount > 0);
  const active = new Set(pos.map((r) => r.month));
  const first = [...active].sort()[0];
  return months.map((m, i) => {
    if (!first || m < first) return "尚未合作";
    const cut = i === months.length - 1 ? end : monthEnd(m);
    const p = profileOf("", rows.filter((r) => r.month <= m) as CleanRow[], months.slice(0, i + 1), cut, rules);
    if (p?.warn) return "断档";
    if (p?.drop) return "用量下滑";
    if (!active.has(m)) return "未订货";
    return i >= STREAK_MONTHS - 1 && months.slice(i - STREAK_MONTHS + 1, i + 1).every((x) => active.has(x)) ? "连续订货" : "偶发订货";
  });
}
