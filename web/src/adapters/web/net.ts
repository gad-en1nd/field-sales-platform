import type { Net } from "../types";
import { auth } from "./auth";
import { blockedByGate, gatedFetch } from "./gate";

// 以请求成败为准，navigator.onLine 只用来感知重连
let wake: WakeLockSentinel | null = null;

export const net: Net = {
  online: () => navigator.onLine,
  onChange(fn) { window.addEventListener("online", fn); window.addEventListener("offline", fn); },
  async put(url, headers, body, signal) {
    const same = url.startsWith("/");
    // 同源（本机开发的媒体接口）要过访问门；OSS 直传是别的域名，不经过门
    const r = same ? await gatedFetch(url, { method: "PUT", body, headers, signal, credentials: auth.requestInit().credentials })
      : await fetch(url, { method: "PUT", body, headers, signal });
    return same && blockedByGate(r) ? 407 : r.status;
  },
  async keepAwake(on) {
    if (!on) { try { await wake?.release(); } catch { /* 已释放 */ } wake = null; return true; }
    try { wake = await navigator.wakeLock.request("screen"); return true; } catch { return false; }
  },
  onForeground(fn) {
    document.addEventListener("visibilitychange", () => { if (!document.hidden) fn(); });
    window.addEventListener("focus", fn);
  },
};
