import { accountScope, withSessionLock, withTimeout, type AccountScope } from "@/adapters/web/account";
import { invalidateReads, reuseRead } from "./recent";
import { auth } from "@/adapters/web/auth";
import { blockedByGate, GATE_MESSAGE, gatedFetch } from "@/adapters/web/gate";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public fields: Record<string, string> = {}, public requestId?: string) { super(message); }
}

type Query = Record<string, string | number | boolean | null | undefined>;
let onAuthError: (e: ApiError) => void = () => {};
export const setAuthErrorHandler = (f: (e: ApiError) => void) => { onAuthError = f; };
const AUTH_CODES = new Set(["unauthenticated", "must_change_password", "role_required"]);

export async function apiRequest<T>(method: string, path: string, body?: unknown, { query, signal, quietAuth = false }: {
  query?: Query; signal?: AbortSignal; quietAuth?: boolean;
} = {}): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v != null && v !== "") qs.set(k, String(v));
  const search = qs.toString();
  const scope = accountScope.value;
  const init = auth.requestInit();
  if (signal?.aborted) throw signal.reason;
  const raw = body instanceof Blob;
  const res = await gatedFetch(`/api${path}${search ? `?${search}` : ""}`, {
    method, signal: signal ?? scope?.signal, cache: "no-store",
    credentials: init.credentials,
    headers: {
      ...(body !== undefined ? { "content-type": raw ? body.type || "application/octet-stream" : "application/json" } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
    body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (method !== "GET" && res.ok) invalidateReads();
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { if (res.ok) throw new Error("服务器响应格式有误"); }
  if (scope?.signal.aborted) throw scope.signal.reason;
  // 门重试过仍被拦：门密码失效（例如账号被删），不是作战台登录失效。用 407（要先过前面那道门）区分，所有按 401 登出的逻辑都不会触发
  if (blockedByGate(res)) throw new ApiError(407, "gate", GATE_MESSAGE);
  if (!res.ok) {
    const e = new ApiError(res.status, data?.error ?? "error", data?.message ?? `请求失败（${res.status}）`, data?.fields ?? {}, data?.requestId);
    if (!quietAuth && scope === accountScope.value && path !== "/me" && path !== "/auth/login" &&
        (e.status === 401 || AUTH_CODES.has(e.code))) onAuthError(e);
    throw e;
  }
  return data as T;
}

export const api = {
  get: <T>(path: string, query?: Query) => apiRequest<T>("GET", path, undefined, { query }),
  post: <T>(path: string, body: unknown = {}) => apiRequest<T>("POST", path, body),
  patch: <T>(path: string, body: unknown = {}) => apiRequest<T>("PATCH", path, body),
  put: <T>(path: string, body: unknown = {}) => apiRequest<T>("PUT", path, body),
  del: <T>(path: string, query?: Query) => apiRequest<T>("DELETE", path, undefined, { query }),
};

// 仅地图和计划搜索的城市基础数据可跨页面复用。详情、权限和交易数据仍实时读取。
export function cityRead<T>(path: "/stores" | "/districts", city: string, view?: "map") {
  const scope = accountScope.value;
  const query = { city, view };
  if (!scope) return api.get<T>(path, query);
  return reuseRead(JSON.stringify([path, city, view]), () =>
    withTimeout(scope, 25_000, (signal) => apiRequest<T>("GET", path, undefined, { query, signal })));
}

export async function verifyAccount(scope: AccountScope) {
  try {
    const me = await withTimeout(scope, 15_000, (signal) =>
      apiRequest<{ user: { code: string }; activeRoleId: number | null }>("GET", "/me", undefined, { signal }));
    if (me.user.code !== scope.account || me.activeRoleId !== scope.roleId) {
      throw new ApiError(401, "unauthenticated", "登录身份已变更，请重新登录");
    }
  } catch (e) {
    if (e instanceof ApiError && e.status === 401 && scope === accountScope.value) onAuthError(e);
    throw e;
  }
}

/** 查验 Cookie 后才读取要落盘的业务数据或显示敏感字段。 */
export function withVerifiedAccount<T>(scope: AccountScope, read: (signal: AbortSignal) => Promise<T>) {
  return withSessionLock(async () => {
    await verifyAccount(scope);
    return withTimeout(scope, 25_000, read);
  }, scope.signal, "shared");
}
