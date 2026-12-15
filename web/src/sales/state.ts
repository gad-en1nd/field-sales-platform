// 销售端的共享状态：本周路线（/api/sales/home）、弹层、离线时的缓存
import { computed, markRaw, reactive, watch } from "vue";
import { api, apiRequest, ApiError, withVerifiedAccount } from "@/api/client";
import { accountScope } from "@/adapters/web/account";
import type { Rules } from "@shared/checkin";

export type PlanItem = {
  id: number; store: { code: string; name: string; lng: number; lat: number; district: string | null; status: string; paused: boolean };
  lane: string; reason: string | null; source: string; salesEdit?: "添加" | "挪动" | null; fromSp: string | null; carried: boolean; day: number; disp: number; seq: number | null;
  done: { day: number; review: string | null } | null;
};
export type Handover = { code: string; district: string; mode: string; status: string; effectiveAt: string; movedCards: number; from: string | null; to: string | null; out: boolean };
export type RecRow = { clientId: string; store: string; startedAt: string; durationS: number | null; status: string; interrupted: boolean };
export type Home = {
  me: { code: string; name: string; color: string | null; avatarChar: string | null }; city: { code: string; name: string };
  areas: { code: string; name: string }[]; rules: Rules & { tripKm: number; tripKmh: number };
  handovers: Handover[]; week: { monday: string; dates: string[]; today: number; nextOpen?: boolean };
  quota: number[]; plan: { publishedAt: string | null; items: PlanItem[] } | null; recToday: RecRow[];
};

const CACHE = "sales-home";
const initialState = () => ({
  home: null as Home | null,
  /** 离线时显示的是上次缓存的路线 */
  stale: false,
  err: "",
  /** 当前选中的门店（地图上红色水滴） */
  sel: null as string | null,
  /** 日期条：null = 全周 */
  day: null as number | null,
  /** 地图上的区界（只画本人片区） */
  rings: [] as { code: string; name: string; rings: [number, number][][]; center: [number, number] | null }[],
  /** 本次打开后本机录的段（还没出现在 recToday 里的） */
  localRecs: [] as RecRow[],
  sheet: null as null | { kind: "checkin"; store: string; edit?: EditTarget } | { kind: "report"; name?: string } | { kind: "hand"; code: string },
  /** 手机路线页：false = 整屏列表（默认），true = 整屏地图 + 浮卡 */
  mapMode: false,
  /** 我的记录要刷新 */
  recordsKey: 0,
});
export const S = reactive(initialState());
let ringsFor = "";
watch(accountScope, () => { Object.assign(S, initialState()); ringsFor = ""; }, { flush: "sync" });

export type EditTarget = { code: string; result: string | null; gapReason: string | null; promisedDate: string | null; note: string | null; answers: Record<string, unknown> };

function applyHome(h: Home) {
  // null 也是用户主动选择的“全周”，同一周轮询时保留。
  if (S.home?.week.monday !== h.week.monday) {
    S.day = h.week.today >= 0 && h.week.today < 7 ? h.week.today : null;
    S.sel = null;
  }
  S.home = h;
}

export async function loadHome() {
  const scope = accountScope.value;
  if (!scope?.roleId) return;
  try {
    const h = await withVerifiedAccount(scope, (signal) => apiRequest<Home>("GET", "/sales/home", undefined, { signal }));
    if (scope.signal.aborted) return;
    applyHome(h); S.stale = false; S.err = "";
    await scope.store.set(CACHE, h).catch(() => {});
    if (scope.signal.aborted) return;
    S.localRecs = S.localRecs.filter((r) => !h.recToday.some((x) => x.clientId === r.clientId && x.status === "已上传"));
  } catch (e) {
    if (scope.signal.aborted) return;
    if (e instanceof ApiError && e.status < 500) { S.err = e.message; return; } // 5xx 多半是网关连不上后端，按离线处理
    const c = await scope.store.get<Home>(CACHE).catch(() => null);
    if (scope.signal.aborted) return;
    if (c) { applyHome(c); S.stale = true; }
    S.err = "连不上服务器，显示的是上次打开时的路线";
  }
}

export async function loadRings() {
  const h = S.home, scope = accountScope.value;
  if (!h || ringsFor === h.city.code + h.areas.map((a) => a.code).join()) return;
  try {
    const ds = await api.get<{ code: string; name: string; center: [number, number] | null; boundary: [number, number][][] }[]>("/districts", { city: h.city.code });
    if (scope?.signal.aborted) return;
    const mine = new Set(h.areas.map((a) => a.code));
    S.rings = ds.filter((d) => mine.has(d.code)).map((d) => ({ code: d.code, name: d.name, rings: markRaw(d.boundary ?? []), center: d.center }));
    ringsFor = h.city.code + h.areas.map((a) => a.code).join();
  } catch { /* 区界拿不到不影响路线 */ }
}

/** 今天这家店的录音（服务器上的 + 本机刚录的） */
export function recsOf(store: string) {
  const srv = S.home?.recToday.filter((r) => r.store === store) ?? [];
  const loc = S.localRecs.filter((r) => r.store === store && !srv.some((x) => x.clientId === r.clientId));
  return [...srv, ...loc].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** 按计划顺序一次建索引，列表、地图和搜索结果共用站序。 */
const planIndex = computed(() => {
  const days = Array.from({ length: 7 }, () => [] as PlanItem[]);
  const stores = new Map<string, PlanItem>(), stops = new Map<PlanItem, number>();
  for (const it of S.home?.plan?.items ?? []) {
    stops.set(it, (days[it.disp] ??= []).push(it));
    if (!stores.has(it.store.code)) stores.set(it.store.code, it);
  }
  return { days, stores, stops };
});
export const dayItems = (d: number) => planIndex.value.days[d] ?? [];
export const posOf = (it: PlanItem) => ({ d: it.disp, n: planIndex.value.stops.get(it) ?? 0 });
export const itemOf = (code: string) => planIndex.value.stores.get(code) ?? null;
