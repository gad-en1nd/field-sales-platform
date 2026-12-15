// 销售自己排计划：改动即时生效；改完刷新路线，并把这份计划记成“看过”，免得路线页提示“运营调整了计划”
import { accountScope, writeAccountValue } from "@/adapters/web/account";
import { api } from "@/api/client";
import { loadHome, S } from "./state";

/** 路线页记下上次看到的卡（id → 排的那天），运营改了才提示 */
export const planSigKey = () => {
  const scope = accountScope.value, h = S.home;
  return h?.plan && scope ? `plan:${scope.roleId}:${h.week.monday}` : "";
};
export function rememberPlan() {
  const scope = accountScope.value, key = planSigKey();
  if (!scope || !key) return;
  writeAccountValue(scope.account, key, JSON.stringify(Object.fromEntries((S.home?.plan?.items ?? []).map((it) => [it.id, it.day]))));
}

/** 本周改完刷新路线；下周草稿（销售也能排）不动路线，由排计划页自己重读 */
export async function planCall<T = { ok: boolean }>(path: string, body: Record<string, unknown> = {}, week: "cur" | "next" = "cur") {
  const r = await api.post<T>(`/sales/plan${path}`, week === "next" ? { ...body, week } : body);
  if (week === "cur") { await loadHome(); rememberPlan(); }
  return r;
}
