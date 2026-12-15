import { accountScope } from "@/adapters/web/account";
import { verifyAccount } from "./client";
import { blockedByGate, gatedFetch } from "@/adapters/web/gate";

// 手动处理重定向可识别签发接口的 410，正常媒体仍由浏览器直接播放或显示。
export async function mediaExpired(url: string, signal: AbortSignal) {
  const scope = accountScope.value;
  const response = await gatedFetch(url, { redirect: "manual", credentials: "same-origin", cache: "no-store", signal });
  if (response.status === 401 && !blockedByGate(response) && scope) await verifyAccount(scope).catch(() => {});
  return response.status === 410;
}
