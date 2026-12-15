import { md } from "@/ui";

/** 本周一 00:00（本机时间；用户都在北京时间） */
export function weekStart(now = new Date(), offset = 0) {
  const d = new Date(now); d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + offset * 7);
  return d;
}
/** “11/2 – 11/8” */
export const weekLabel = (now = new Date()) => { const a = weekStart(now); return `${md(a)} – ${md(new Date(+a + 6 * 864e5))}`; };
