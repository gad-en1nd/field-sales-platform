import { ref } from "vue";

export const GATE_MESSAGE = "访问门验证没通过，请刷新页面，按提示重新输入门的用户名和密码";
export const gatePaused = ref(false);

/** 访问门回 401 网页，业务会话失效回 401 JSON。 */
export const blockedByGate = (r: Response) =>
  r.status === 401 && !(r.headers.get("content-type") ?? "").includes("json");

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let active: { pending: number; retry?: Promise<Response> } | undefined;

/**
 * 同源请求专用的 fetch。浏览器有时先不带门密码发请求、吃一个 401，再补带上。
 * 同一时刻被门拦下的一批请求只派一个“探门”重发（300 毫秒后）：探通了，其余请求各自再发一次（这时已带密码，
 * 不会多记失败次数）；探不通，其余请求不再发，整页暂停自动重试（失败时总请求数 ≤ 原请求数 + 1）。
 * body 只能是字符串、Blob、ArrayBuffer 这类可重复发送的内容。
 */
export async function gatedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const batch = active ??= { pending: 0 };
  batch.pending++;
  try {
    const first = await fetch(url, init);
    if (!blockedByGate(first)) return first;
    if (!batch.retry) {
      void first.body?.cancel().catch(() => {});
      batch.retry = wait(300).then(() => {
        init.signal?.throwIfAborted();
        return fetch(url, init);
      });
      const probe = await batch.retry;
      if (blockedByGate(probe)) gatePaused.value = true;
      return probe;
    }
    const probe = await batch.retry.catch(() => null);
    if (!probe || blockedByGate(probe)) { gatePaused.value = true; return first; }
    void first.body?.cancel().catch(() => {});
    init.signal?.throwIfAborted();
    return await fetch(url, init);
  } finally {
    if (--batch.pending === 0) active = undefined;
  }
}

/** 可选：站点前面另加了一层访问门、并支持换发免输 Cookie 时，构建前用 VITE_GATE_ISSUE_PATH 指定换发地址，
 *  页面打开后请求一次。没配就什么也不做。 */
export function claimGateCookie() {
  const path = import.meta.env.VITE_GATE_ISSUE_PATH as string | undefined;
  if (!path) return;
  void fetch(path, { credentials: "same-origin", cache: "no-store" }).then((r) => r.body?.cancel()).catch(() => {});
}
