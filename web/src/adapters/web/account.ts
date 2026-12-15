import { shallowRef } from "vue";
import { localStore } from "./store";

function createScope(account: string, roleId: number | null) {
  const controller = new AbortController();
  return { account, roleId, controller, signal: controller.signal, store: localStore(account, roleId ?? 0) };
}
export type AccountScope = ReturnType<typeof createScope>;
export const accountScope = shallowRef<AccountScope | null>(null);

export function setAccountScope(account?: string, roleId: number | null = null) {
  accountScope.value?.controller.abort();
  accountScope.value = account ? createScope(account, roleId) : null;
}

export function requireAccountScope(): AccountScope {
  const scope = accountScope.value;
  if (!scope) throw new Error("请先登录");
  return scope;
}

const keyOf = (account: string, key: string) => `fo-account:${encodeURIComponent(account)}:${key}`;
export function readAccountValue(account: string, key: string) {
  try { return localStorage.getItem(keyOf(account, key)); } catch { return null; }
}
export function writeAccountValue(account: string, key: string, value: string) {
  try { localStorage.setItem(keyOf(account, key), value); } catch { /* 隐私模式 */ }
}
export function clearAccountValues(account: string) {
  const prefix = keyOf(account, "");
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) localStorage.removeItem(key);
    }
  } catch { /* 隐私模式 */ }
}

// Cookie 和活动身份在同源标签页间共享。变更会话与发送发件箱使用同一把锁。
export async function withSessionLock<T>(work: () => Promise<T>, signal?: AbortSignal, mode: LockMode = "exclusive"): Promise<T> {
  return navigator.locks ? navigator.locks.request("fieldops-session", { signal, mode }, work) : work();
}

export async function withTimeout<T>(scope: AccountScope, ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (scope.signal.aborted) throw scope.signal.reason;
  const controller = new AbortController();
  const abort = () => controller.abort(scope.signal.reason);
  scope.signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("请求超时")), ms);
  try { return await work(controller.signal); }
  finally { clearTimeout(timer); scope.signal.removeEventListener("abort", abort); }
}
