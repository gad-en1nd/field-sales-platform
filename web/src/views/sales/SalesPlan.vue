<template>
  <div class="cc-side sales-plan">
    <div class="sp-top">
      <button class="cc-btn txt sales-back" @click="back"><span v-html="ic('arrowLeft')" />路线</button>
      <span class="sp" />
      <button class="cc-btn sm" :disabled="busy || !v?.items" @click="routeSort"><span v-html="ic('route', 16)" />顺路重排</button>
    </div>
    <div class="sp-hd">
      <b>排计划</b>
      <span class="cc-sub">{{ wk === "next" ? "下周草稿，周一 0 点发布；运营也看得到、能改" : "改了马上生效，运营看得到" }}</span>
    </div>
    <div class="cc-seg sp-wk" role="tablist" aria-label="哪一周">
      <button role="tab" :aria-selected="wk === 'cur'" :class="{ on: wk === 'cur' }" @click="pickWeek('cur')">本周</button>
      <button role="tab" :aria-selected="wk === 'next'" :class="{ on: wk === 'next' }" @click="pickWeek('next')">下周{{ h && !h.week.nextOpen ? "（未开放）" : "" }}</button>
    </div>
    <div v-if="!v" class="cc-empty">{{ wk === "next" ? (nxErr || "正在加载下周…") : (S.err || "正在加载…") }}</div>
    <div v-else-if="!v.open" class="cc-empty">下周草稿还没生成，生成后就能在这里排下周。</div>
    <div v-else-if="!v.items" class="cc-empty">本周计划还没发布，发布后才能排。</div>
    <template v-else>
      <div class="ph-days">
        <button v-for="(x, d) in DAYN" :key="d" :class="{ on: day === d }" :disabled="d < v.week.today" :aria-pressed="day === d" @click="pickDay(d)">
          {{ d === v.week.today ? "今天" : x }}<i :class="{ over: over(d) > 0 }">{{ dayItems(d).length }}/{{ v.quota[d] }}</i>
        </button>
      </div>
      <div class="ph-cap">
        <b>{{ dayTxt(day) }} {{ mdOf(v.week.dates[day]!) }}</b>
        <span>
          名额 {{ v.quota[day] }} 家，排了 {{ dayItems(day).length }} 家
          <span v-if="over(day) > 0" class="cc-tag org">超名额 {{ over(day) }}</span>
        </span>
      </div>
      <div v-if="!dayItems(day).length" class="cc-empty">这天还没有安排，在下面搜店加进来</div>
      <div v-else class="sp-list">
        <article v-for="(it, i) in dayItems(day)" :key="it.id" class="sp-card" :class="{ done: !!it.done }">
          <i class="ph-bul" :class="{ ok: !!it.done, rd: !it.done && it.lane === '1' }"><span v-if="it.done" v-html="ic('check', 14)" /><template v-else>{{ i + 1 }}</template></i>
          <div class="t">
            <button class="nm" @click="router.push(`/sales/store/${it.store.code}`)">{{ it.store.name }}</button>
            <span>{{ it.salesEdit === "添加" ? "自己加的" : LANE[it.lane]?.s ?? it.lane }}{{ it.salesEdit === "挪动" ? " · 挪过" : "" }} · {{ dshort(it.store.district) || "—" }}{{ mineDistrict(it) ? "" : " · 别人的片区" }}{{ it.done ? " · 已打卡" : "" }}</span>
          </div>
          <div v-if="!it.done" class="acts">
            <button class="cc-ibtn" aria-label="往前挪" :disabled="busy || (i === 0 && day <= Math.max(0, v.week.today))" @click="move(it, -1)" v-html="ic('arrowUp', 18)" />
            <button class="cc-ibtn" aria-label="往后挪" :disabled="busy || (i === dayItems(day).length - 1 && day >= 6)" @click="move(it, 1)" v-html="ic('arrowDown', 18)" />
            <label class="sp-day">
              <span class="sr-only">改到哪天</span>
              <select :value="day" :disabled="busy" aria-label="改到哪天" @change="moveTo(it, +($event.target as HTMLSelectElement).value)">
                <option v-for="d in openDays" :key="d" :value="d">{{ dayTxt(d) }}</option>
              </select>
            </label>
            <span class="gap" />
            <button class="cc-ibtn" aria-label="移出计划" :disabled="busy" @click="remove(it)" v-html="ic('x', 18)" />
          </div>
        </article>
      </div>

      <section class="sp-add">
        <div class="ph-cap"><b>加店到{{ wk === "next" ? "下" : "" }}{{ dayTxt(day) }}</b><span>本城门店都能加</span></div>
        <label class="cc-search sp-input">
          <span v-html="ic('search', 16)" />
          <input v-model="q" placeholder="店名或地址" autocomplete="off" enterkeyhint="search" aria-label="搜要加的门店">
          <button v-if="q" class="cc-ibtn" title="清除" @click="q = ''" v-html="ic('x')" />
        </label>
        <div v-if="q.trim()" class="cc-sub">{{ failed ? "搜索失败，请稍后重试" : hits == null ? "正在搜…" : hits.length ? `${hits.length} 家匹配` : "没有匹配" }}</div>
        <div v-if="hits?.length" class="ph-rows">
          <div v-for="s in hits" :key="s.code" class="ph-row sp-hit">
            <span class="t"><b>{{ s.name }}</b><span>{{ s.mine ? "我的片区" : "别人的片区" }} · {{ dshort(s.district) || "—" }}{{ s.status !== "在营" ? ` · ${s.status}` : "" }}{{ s.address ? ` · ${s.address}` : "" }}</span></span>
            <span v-if="itemOf(s.code)" class="cc-sub sp-in">已排{{ dayTxt(itemOf(s.code)!.disp) }}</span>
            <button v-else class="cc-btn sm pri" :disabled="busy || !OPEN.includes(s.status)" @click="add(s)">加入</button>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
// 销售自己排本周计划和下周草稿：加本城任意门店、删、上下挪、改天、顺路重排；加的占名额，满了照样加、标超名额，不挤别的卡
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api, ApiError } from "@/api/client";
import { dshort, esc, ic, showToast } from "@/ui";
import { type PlanItem, S } from "@/sales/state";
import { planCall } from "@/sales/plan";
import { DAYN, LANE } from "@shared/visit";

type Hit = { code: string; name: string; address: string | null; district: string | null; status: string; bizType: string | null; mine: boolean };
const OPEN = ["在营", "疑似关店"];
type Week = { monday: string; dates: string[]; today: number };
type View = { week: Week; quota: number[]; open: boolean; items: PlanItem[] | null };
const router = useRouter(), route = useRoute();
const h = computed(() => S.home);
const busy = ref(false);
// 本周用路线页的数据；下周草稿单独读（下周也归销售自己排）
const wk = ref<"cur" | "next">(route.query.week === "next" ? "next" : "cur");
const nx = ref<View | null>(null), nxErr = ref("");
async function loadNext() {
  try { const r = await api.get<{ week: Week; open: boolean; quota: number[]; plan: { items: PlanItem[] } | null }>("/sales/plan", { week: "next" });
    nx.value = { week: r.week, quota: r.quota, open: r.open, items: r.plan?.items ?? null }; nxErr.value = "";
  } catch (e) { nxErr.value = e instanceof ApiError ? e.message : "下周没读到，请检查网络后重试"; }
}
const v = computed<View | null>(() => wk.value === "next" ? nx.value
  : h.value ? { week: h.value.week, quota: h.value.quota, open: true, items: h.value.plan?.items ?? null } : null);
const idx = computed(() => {
  const days = Array.from({ length: 7 }, () => [] as PlanItem[]), stores = new Map<string, PlanItem>();
  for (const it of v.value?.items ?? []) { days[it.disp]!.push(it); if (!stores.has(it.store.code)) stores.set(it.store.code, it); }
  return { days, stores };
});
const dayItems = (d: number) => idx.value.days[d] ?? [];
const itemOf = (code: string) => idx.value.stores.get(code) ?? null;
const from = computed(() => Math.max(0, v.value?.week.today ?? 0));
const day = ref(wk.value === "next" ? 0 : Math.max(0, S.day ?? h.value?.week.today ?? 0));
watch(from, (t) => { if (day.value < t) day.value = t; }, { immediate: true });
function pickWeek(w: "cur" | "next") {
  if (wk.value === w) return;
  wk.value = w; day.value = w === "next" ? 0 : Math.max(0, S.day ?? h.value?.week.today ?? 0);
  void router.replace({ query: w === "next" ? { week: "next" } : {} });
  if (w === "next") void loadNext();
}
if (wk.value === "next") void loadNext();
const openDays = computed(() => [0, 1, 2, 3, 4, 5, 6].filter((d) => d >= from.value));
const mdOf = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8)}`;
const over = (d: number) => dayItems(d).length - (v.value?.quota[d] ?? 0);
const mineDistrict = (it: PlanItem) => !it.store.district || (h.value?.areas ?? []).some((a) => a.name === it.store.district);
const pickDay = (d: number) => { day.value = d; if (wk.value === "cur") S.day = d; };
/** 改完：本周 planCall 已刷新路线，下周重读草稿 */
async function call<T = { ok: boolean }>(path: string, body: Record<string, unknown> = {}) {
  const w = wk.value, r = await planCall<T>(path, body, w);
  if (w === "next") await loadNext();
  return r;
}
const back = () => (window.history.state?.back ? router.back() : router.replace("/sales"));

async function run<T>(f: () => Promise<T>) {
  if (busy.value) return null;
  busy.value = true;
  try { return await f(); } catch (e) {
    showToast(esc(e instanceof ApiError ? e.message : "没改成，请检查网络后重试"));
    return null;
  } finally { busy.value = false; }
}

const move = (it: PlanItem, dir: 1 | -1) => run(async () => {
  const r = await call<{ day: number }>(`/items/${it.id}/move`, { dir });
  if (r.day !== day.value) { day.value = r.day; showToast(`${esc(it.store.name)} 挪到了${dayTxt(r.day)}`); }
});
const moveTo = (it: PlanItem, d: number) => run(async () => {
  await call(`/items/${it.id}/move`, { day: d });
  showToast(`${esc(it.store.name)} 改到了${dayTxt(d)}`);
});
const remove = (it: PlanItem) => run(async () => {
  const r = await call<{ kind: string }>(`/items/${it.id}/remove`);
  showToast(`已从计划${r.kind === "跳过" ? "跳过" : "移出"}：${esc(it.store.name)}`, () => { void run(() => call(`/items/${it.id}/restore`)); });
});
const add = (s: Hit) => run(async () => {
  const d = day.value;
  const r = await call<{ over: boolean }>("/items", { store: s.code, day: d });
  showToast(`已加到${dayTxt(d)}：${esc(s.name)}${r.over ? "（这天超名额了）" : ""}`);
});
const routeSort = () => run(async () => { await call("/route"); showToast("已按顺路重排，自己加的店留在原来那天"); });
const dayTxt = (d: number) => d === v.value?.week.today ? "今天" : `周${DAYN[d]}`;

// 搜店（同搜门店页，本城看得到的，本人片区排前）
const q = ref(""), hits = ref<Hit[] | null>(null), failed = ref(false);
watch(q, (v, _, onCleanup) => {
  failed.value = false; hits.value = null;
  if (!v.trim()) return;
  let current = true;
  const timer = window.setTimeout(async () => {
    try { const rows = await api.get<Hit[]>("/sales/search", { q: v.trim() }); if (current) hits.value = rows; } catch { if (current) failed.value = true; }
  }, 250);
  onCleanup(() => { current = false; clearTimeout(timer); });
});
</script>

<style scoped>
.sales-plan { gap: 14px; }
.sp-top { display: flex; align-items: center; gap: 8px; }
.sp-top .sp { flex: 1; }
.sp-hd { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.sp-wk { align-self: flex-start; }
.sp-hd b { font-size: 24px; line-height: 30px; letter-spacing: -.01em; }
.ph-days button:disabled { opacity: .35; cursor: default; }
.ph-days button i.over { color: var(--t-org, #c2620a); font-weight: 600; }
.ph-days button.on i.over { color: #ffb36b; }
.ph-cap .cc-tag { margin-left: 4px; }
.sp-list { display: flex; flex-direction: column; border-top: 1px solid var(--ln); }
.sp-card { display: grid; grid-template-columns: 26px minmax(0, 1fr); align-items: center; column-gap: 10px; row-gap: 6px; padding: 10px 0; border-bottom: 1px solid var(--ln); }
.sp-card .t { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.sp-card .nm { border: 0; background: none; padding: 0; font: inherit; font-size: 15px; font-weight: 600; color: var(--ink); text-align: left; cursor: pointer; overflow-wrap: anywhere; }
.sp-card .t > span { font-size: 12px; color: var(--ink-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sp-card.done .nm { color: var(--ink-3); }
.sp-card .acts { grid-column: 2; display: flex; align-items: center; gap: 4px; margin-left: -8px; }
.sp-card .acts .gap { flex: 1; }
.sp-card .cc-ibtn { width: 36px; height: 36px; }
.sp-day select { height: 36px; min-width: 84px; padding: 0 6px; border: 1px solid var(--ln); border-radius: 8px; background: var(--surface); font: inherit; font-size: 16px; color: var(--ink); }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.sp-add { display: flex; flex-direction: column; gap: 10px; margin-top: 6px; }
.sp-input { width: auto; height: 44px; border-radius: 22px; }
.sp-hit { display: flex; align-items: center; gap: 10px; }
.sp-hit .t { flex: 1; min-width: 0; }
.sp-hit .cc-btn { flex: none; height: 36px; }
.sp-in { flex: none; }
</style>
