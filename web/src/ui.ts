import { reactive } from "vue";
import { ICONS } from "@/icons";

/** 底部提示条：5 秒消失；带“撤销”的 8 秒，底部细线倒计时；鼠标放上去暂停 */
export const toast = reactive({ html: "", undo: null as null | (() => void), timer: 0, seq: 0, ms: 0, left: 0, until: 0, paused: false });
function armToast(ms: number) {
  clearTimeout(toast.timer);
  toast.left = ms; toast.until = Date.now() + ms;
  toast.timer = window.setTimeout(hideToast, ms);
}
export function hideToast() { clearTimeout(toast.timer); toast.html = ""; toast.undo = null; toast.paused = false; }
export function showToast(html: string, undo?: () => void) {
  toast.html = html;
  toast.undo = undo ?? null;
  toast.seq++; toast.ms = undo ? 8000 : 5000; toast.paused = false;
  armToast(toast.ms);
}
export function pauseToast() {
  if (!toast.html || toast.paused) return;
  clearTimeout(toast.timer); toast.left = Math.max(0, toast.until - Date.now()); toast.paused = true;
}
export function resumeToast() { if (toast.paused) { toast.paused = false; armToast(toast.left); } }

/** 统一的确认弹窗（替换浏览器原生弹窗）。choice：ok 主操作、alt 第二操作、null 取消 */
export type Ask = { title: string; body?: string; ok?: string; alt?: string; danger?: boolean; input?: { placeholder?: string; required?: boolean } };
type Answer = { choice: "ok" | "alt" | null; value: string };
export const dialog = reactive<{ ask: Ask | null; value: string; done: ((a: Answer) => void) | null }>({ ask: null, value: "", done: null });
export const ask = (a: Ask) => new Promise<Answer>((done) => { dialog.done?.({ choice: null, value: "" }); dialog.ask = a; dialog.value = ""; dialog.done = done; });
export function closeDialog(choice: Answer["choice"]) {
  const d = dialog.done, value = dialog.value.trim();
  dialog.ask = null; dialog.done = null;
  d?.({ choice, value });
}

export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
/** 后端拼的理由里带“·”分隔，界面不用“·”，显示时换成空格 */
export const nodot = (s: string | null | undefined) => (s ?? "").replace(/\s*·\s*/g, " ");
/** “示例市示例南区” → “示例南区” */
export const dshort = (a: string | null | undefined) => (a ?? "").replace(/^.+?市(?=.)/, "");
export const md = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;
export const hm = (t: string | Date) => {
  const d = new Date(t);
  return `${md(d)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** 距离：1 公里内按 10 米取整 */
export const km = (m: number) => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
export const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
export const pct = (x: number | null | undefined) => x == null || Number.isNaN(x) ? "—" : `${Math.round(x * 100)}%`;

/** 图标：Lucide 路径（icons.ts）。旧键名保留为别名 */
const ALIAS: Record<string, string> = { cal: "calendar", chk: "clipboardCheck", chart: "barChart", sync: "refresh", pin: "mapPin", tag: "store", swap: "arrowLR", wallet: "cart", gear: "settings" };
export const ICO: Record<string, string> = { ...ICONS, ...Object.fromEntries(Object.entries(ALIAS).map(([a, b]) => [a, ICONS[b] ?? ""])) };
export const ic = (k: string, sz?: number) =>
  `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"${sz ? ` style="width:${sz}px;height:${sz}px"` : ""}>${ICONS[ALIAS[k] ?? k] ?? ""}</svg>`;

/** 金额：¥1,234；过万写“¥1.2 万” */
export const yuan = (v: number) => `¥${Math.round(v).toLocaleString("zh-CN")}`;
export const wan = (v: number) => Math.abs(v) >= 1e4 ? `¥${(v / 1e4).toFixed(1)} 万` : yuan(v);
export const share = (a: number, b: number) => b ? `${Math.round((a / b) * 100)}%` : "—";
/** 账本统计期：“6–9 月” */
export const perOf = (months: string[]) => months.length ? `${+months[0]!.slice(5)}–${+months[months.length - 1]!.slice(5)} 月` : "—";
/** 财务信息四个品类的颜色（牛奶、咖啡、辅料、其他） */
export const FIN_CC = ["#007aff", "#7db7ff", "#aeaeb2", "#dcdce0"];
