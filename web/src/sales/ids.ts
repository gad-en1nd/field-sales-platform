/** UUID v4：crypto.randomUUID 只在 https / 本机地址可用，局域网 http 调试时用 getRandomValues 自己拼 */
export function uuid(): string {
  if (typeof crypto.randomUUID === "function" && window.isSecureContext) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40; b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

let last = 0, n = 0;
const tabId = uuid();
/** 发件箱条目编号：按时间排序、同一毫秒内递增 */
export function jobId() {
  const t = Math.max(Date.now(), last);
  if (t === last) n++; else { last = t; n = 0; }
  return `${t.toString(36).padStart(9, "0")}-${String(n).padStart(4, "0")}-${tabId}`;
}
