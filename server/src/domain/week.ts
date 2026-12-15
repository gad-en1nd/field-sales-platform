// 周与日期一律按北京时间（Asia/Shanghai，无夏令时，固定 +08:00）算。
const H8 = 8 * 3600_000, DAY = 86400_000;

/** 本周一 00:00（北京时间）对应的时刻；offset = 1 为下周一 */
export function mondayAt(now = new Date(), offset = 0) {
  const local = new Date(now.getTime() + H8);
  const sinceMon = (local.getUTCDay() + 6) % 7;
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - sinceMon * DAY;
  return new Date(midnight - H8 + offset * 7 * DAY);
}

/** 下周草稿从本周第几天起生成：0 = 周一（演示值） */
export const DRAFT_OPEN_DAY = 3;
export const draftOpensAt = (monday: Date) => new Date(monday.getTime() + DRAFT_OPEN_DAY * DAY);

/** 时刻对应的北京日期 YYYY-MM-DD */
export const ymd = (t: Date) => new Date(t.getTime() + H8).toISOString().slice(0, 10);

/** 北京时间的星期几：1 = 周一 … 7 = 周日 */
export const isoWeekday = (t = new Date()) => ((new Date(t.getTime() + H8).getUTCDay() + 6) % 7) + 1;

/** 断货类理由带上账本截止日：“已断 12 天…” → “截至 10/31 已断 12 天…” */
export const asOf = (reason: string | null | undefined, end: string | null | undefined) =>
  reason && end ? reason.replace(/^(?:断档|已断) (\d+) 天/, `截至 ${+end.slice(5, 7)}/${+end.slice(8)} 已断 $1 天`) : reason ?? null;
