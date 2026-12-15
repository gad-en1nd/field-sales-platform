import { watch } from "vue";
import { accountScope } from "@/adapters/web/account";

// 调用方显式选择短缓存的只读接口。只存内存，身份变化、写入、切换城市后失效。
type Entry = { until: number; request: Promise<unknown> };
const recent = new Map<string, Entry>();
export const clearRecent = () => recent.clear();
watch(accountScope, clearRecent, { flush: "sync" });
const changes = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("fieldops-read-cache");
changes?.addEventListener("message", clearRecent);
export function invalidateReads() {
  clearRecent();
  changes?.postMessage(null);
}

export function reuseRead<T>(key: string, read: () => Promise<T>): Promise<T> {
  if (!accountScope.value) return read();
  const now = Date.now();
  const hit = recent.get(key);
  if (hit && hit.until > now) return hit.request as Promise<T>;
  for (const [k, entry] of recent) if (entry.until <= now) recent.delete(k);
  if (recent.size >= 12) recent.delete(recent.keys().next().value!);
  const request = read().catch((e) => {
    if (recent.get(key)?.request === request) recent.delete(key);
    throw e;
  });
  recent.set(key, { until: now + 30_000, request });
  return request;
}
