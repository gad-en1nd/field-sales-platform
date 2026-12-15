import type { Auth } from "../types";
import { accountScope, readAccountValue, writeAccountValue } from "./account";
import { gatedFetch } from "./gate";

// 网页通过同源 HttpOnly Cookie 带凭证。时钟偏差按账号保存，随离线打卡提交。
const SKEW_KEY = "clock-skew";
export const auth: Auth = {
  requestInit: () => ({ credentials: "same-origin" }),
  clockSkewMs() {
    const account = accountScope.value?.account;
    const v = account ? readAccountValue(account, SKEW_KEY) : null;
    return v == null ? null : Number(v);
  },
  async syncClock() {
    const scope = accountScope.value;
    if (!scope) return;
    const t0 = Date.now();
    const r = await gatedFetch("/api/time", { credentials: "same-origin", signal: scope.signal, cache: "no-store" });
    if (!r.ok) return;
    const { serverTime } = await r.json() as { serverTime: string };
    const skew = Math.round((t0 + Date.now()) / 2 - new Date(serverTime).getTime());
    if (!scope.signal.aborted && Number.isFinite(skew)) writeAccountValue(scope.account, SKEW_KEY, String(skew));
  },
};
