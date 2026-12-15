<template>
  <div class="cc-side local-page">
    <header><h1 class="cc-h1"><span class="ib" v-html="ic('fileText', 24)" />跑店情报</h1><div class="cc-sub">跑过 {{ all.length }} 家</div></header>
    <div v-if="mapFailed" class="cc-sub" role="alert">未跑门店点位加载失败 <button class="cc-btn sm" @click="loadPoints">重试</button></div>
    <div v-if="err" class="cc-empty" role="alert">{{ err }}</div>
    <div v-else-if="!d" class="cc-empty">正在加载…</div>
    <template v-else>
      <div class="local-toolbar">
        <select v-model="dist" class="cc-select" aria-label="区县"><option value="">全部区县</option><option v-for="x in dists" :key="x" :value="x">{{ x }}</option></select>
        <select v-model="who" class="cc-select" aria-label="销售"><option value="">全部销售</option><option v-for="p in d.people" :key="p.code" :value="p.code">{{ p.name }}</option></select>
        <button v-if="nPick" class="cc-btn txt" @click="clear">清除 {{ nPick }} 个条件</button>
      </div>
      <div class="local-filters">
        <section v-for="x in FIELDS" :key="x.id">
          <h2 class="filter-heading">{{ x.n }}</h2>
          <div class="filter-options"><template v-for="v in opts[x.id]" :key="v">
            <button v-if="show(x.id, v)" class="cc-btn sm" :class="{ selected: picks[x.id]?.has(v) }" :aria-pressed="!!picks[x.id]?.has(v)" @click="tog(x.id, v)">{{ label(x.id, v) }} <span class="cc-mut">{{ cnt(x.id, v) }}</span></button>
          </template></div>
        </section>
      </div>
      <section class="local-results">
        <h2 class="cc-h2">符合条件 {{ rows.length }} 家</h2>
        <div v-for="p in rows.slice(0, n)" :key="p.code" class="cc-card click local-row" role="button" tabindex="0" @click="open(p.code)" @keydown.enter="open(p.code)" @keydown.space.prevent="open(p.code)">
          <b>{{ p.name }}</b>
          <div class="cc-tags"><span v-if="p.district" class="cc-tag">{{ p.district }}</span><span v-if="p.coop" class="cc-tag" :class="p.coop === 'coop_brand' ? 'blue' : ACTIVE_COOP.includes(p.coop) ? 'grn' : p.coop === 'past_coop' ? 'gry' : ''">{{ COOP_LABEL[p.coop]?.replaceAll("·", " ") }}</span>
            <span class="cc-tag">{{ resultLabel(p.result ?? "") }}</span></div>
          <p class="cc-sub">最近跑店 {{ md(new Date(p.t)) }}　{{ p.spName ?? "—" }}　共 {{ p.n }} 次　{{ p.days }} 天前</p>
          <div class="cc-sub">{{ ["milk", "vol", "src", "need"].filter((k) => filled(p.f[k])).map((k) => showVal(p.f[k])).join("　") }}</div>
        </div>
        <div v-if="!rows.length" class="cc-empty">没有符合条件的门店</div>
        <button v-if="rows.length > n" class="cc-btn txt local-more" @click="n += 50">再显示 50 家</button>
      </section>
    </template>
    <Teleport to="body"><div class="cc-legend local-legend"><span><i class="cc-dot blue" />符合条件</span><span><i class="cc-dot visited" />跑过不符合</span><span><i class="cc-dot unvisited" />未跑</span></div></Teleport>
  </div>
</template>

<script setup lang="ts">
// 本地门店数据：拜访清单汇总，按意向、合作状态、新鲜度、牛奶、用量、渠道、需求筛选；牛奶品牌字典在这里管
import { computed, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { api, cityRead } from "@/api/client";
import { type MapDot, useMap } from "@/map";
import { city } from "@/session";
import { ic, md } from "@/ui";
import { ACTIVE_COOP, COOP_LABEL } from "@shared/tags";
import { filled, RESULTS, type ResultKey, showVal } from "@shared/visit";

type Profile = { code: string; name: string; district: string | null; lng: number; lat: number; t: string; result: string | null; sp: string | null; spName: string | null; n: number; days: number; coop: string | null; f: Record<string, unknown> };
type Milk = { id: number; name: string; isDefault: boolean };
type Data = { profiles: Profile[]; people: { code: string; name: string }[]; milks: Milk[] };
const router = useRouter();
const { layers } = useMap();
const d = ref<Data | null>(null), err = ref(""), stores = ref<{ code: string; lng: number; lat: number }[]>([]);
const dist = ref(""), who = ref(""), n = ref(50);
const picks = reactive<Record<string, Set<string>>>({});
const FRESH = ["20 天内", "21–40 天", "41–60 天", "60 天以上"];
const VOL = ["≤5 箱", "6–10 箱", "11–20 箱", ">20 箱", "不清楚"];
const NEED = ["价格", "账期", "配送频次", "试用装", "新品", "辅料", "设备", "暂无"];
const COOPK = ["coop_multi", "coop_milk_only", "coop_aux_only", "coop_other", "coop_brand", "past_coop", "not_coop"];
const FIELDS = [
  { id: "result", n: "意向" }, { id: "coop", n: "合作状态" }, { id: "fresh", n: "数据新鲜度" },
  { id: "milk", n: "现用牛奶" }, { id: "vol", n: "月用奶量" }, { id: "src", n: "进货渠道" }, { id: "need", n: "需求" },
];
const all = computed(() => d.value?.profiles ?? []);
const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
const srcTop = computed(() => {
  const c = new Map<string, number>();
  for (const p of all.value) { const v = norm(p.f.src); if (v) c.set(v, (c.get(v) ?? 0) + 1); }
  return [...c.keys()].sort((a, b) => c.get(b)! - c.get(a)! || a.localeCompare(b, "zh-CN")).slice(0, 8);
});
const opts = computed<Record<string, string[]>>(() => ({
  result: ["meet_yes", "follow", "meet_no", "refused", "absent", "c_met", "c_absent"], coop: COOPK, fresh: FRESH,
  milk: [...(d.value?.milks ?? []).map((m) => m.name), "其他"], vol: VOL, src: [...srcTop.value, "其他"], need: NEED,
}));
function vals(p: Profile, id: string): string[] {
  if (id === "result") return p.result ? [p.result] : [];
  if (id === "coop") return p.coop ? [p.coop] : [];
  if (id === "fresh") return [FRESH[p.days <= 20 ? 0 : p.days <= 40 ? 1 : p.days <= 60 ? 2 : 3]!];
  const v = p.f[id];
  if (id === "src") { const x = norm(v); return x ? [srcTop.value.includes(x) ? x : "其他"] : []; }
  if (id === "milk") { const ms = new Set((d.value?.milks ?? []).map((m) => m.name)); return Array.isArray(v) ? v.map((x) => (ms.has(String(x)) ? String(x) : "其他")) : []; }
  if (id === "vol") return filled(v) ? [VOL.includes(String(v)) ? String(v) : "不清楚"] : [];
  return Array.isArray(v) ? v.map(String) : filled(v) ? [String(v)] : [];
}
const match = (p: Profile, except = "") => (!dist.value || p.district === dist.value) && (!who.value || p.sp === who.value)
  && FIELDS.every((x) => x.id === except || !picks[x.id]?.size || vals(p, x.id).some((v) => picks[x.id]!.has(v)));
const rows = computed(() => all.value.filter((p) => match(p)));
const cnt = (id: string, v: string) => all.value.filter((p) => match(p, id) && vals(p, id).includes(v)).length;
const show = (id: string, v: string) => cnt(id, v) > 0 || !(["result", "coop"].includes(id) || v === "不清楚" || v === "其他");
const resultLabel = (v: string) => v === "meet_yes" ? "有意向" : v === "meet_no" ? "暂无意向" : (RESULTS[v as ResultKey] ?? "—").replaceAll("·", " ");
const label = (id: string, v: string) => id === "result" ? resultLabel(v) : id === "coop" ? (COOP_LABEL[v] ?? v).replaceAll("·", " ") : v;
const tog = (id: string, v: string) => { const s = (picks[id] ??= new Set()); s.has(v) ? s.delete(v) : s.add(v); };
const nPick = computed(() => +!!dist.value + +!!who.value + Object.values(picks).reduce((s, x) => s + x.size, 0));
const clear = () => { dist.value = ""; who.value = ""; for (const k of Object.keys(picks)) delete picks[k]; };
const dists = computed(() => [...new Set(all.value.map((p) => p.district).filter((x): x is string => !!x))].sort());
const open = (code: string) => router.push(`/ops/store/${code}`);

// 地图：符合的高亮、跑过不符合的浅色、没跑的灰点
watch([rows, stores], () => {
  const css = getComputedStyle(document.documentElement);
  const colors = { primary: css.getPropertyValue("--pri").trim(), visited: css.getPropertyValue("--ink-2").trim(), unvisited: css.getPropertyValue("--ink-ph").trim(), border: css.getPropertyValue("--bg").trim() };
  const on = new Set(rows.value.map((p) => p.code)), ran = new Set(all.value.map((p) => p.code));
  const gray: MapDot[] = stores.value.filter((s) => !ran.has(s.code)).map((s) => ({ id: s.code, lng: s.lng, lat: s.lat, radius: 2.5, color: colors.unvisited, weight: 0, fillColor: colors.unvisited, fillOpacity: 0.7 }));
  const runs: MapDot[] = all.value.map((p) => ({ id: p.code, lng: p.lng, lat: p.lat, radius: on.has(p.code) ? 7 : 5, color: colors.border, weight: 1.5,
    fillColor: on.has(p.code) ? colors.primary : colors.visited, fillOpacity: on.has(p.code) ? 1 : 0.6, tooltip: p.name }));
  layers.dots = [...gray, ...runs.filter((x) => x.fillColor !== colors.primary), ...runs.filter((x) => x.fillColor === colors.primary)];
}, { deep: false });
layers.onDot = open;

const mapFailed = ref(false);
async function loadPoints() {
  if (!city.value) return;
  mapFailed.value = false;
  try { stores.value = await cityRead<typeof stores.value>("/stores", city.value.code, "map"); }
  catch { mapFailed.value = true; }
}
watch(() => city.value?.code, async (c, _, cleanup) => {
  if (!c) return;
  let active = true;
  cleanup(() => { active = false; });
  try {
    const data = await api.get<Data>("/ops/data/local", { city: c });
    if (!active) return;
    d.value = data;
    void loadPoints();
  } catch (e) { err.value = (e as Error).message; }
}, { immediate: true });
</script>

<style scoped>
.local-page { overflow-y: auto; min-height: 0; }
.local-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.local-toolbar .cc-select { height: 32px; padding: 0 10px; font-size: 13px; max-width: 100%; }
.local-filters { display: flex; flex-direction: column; gap: 12px; }
.filter-heading { margin: 0 0 4px; font-size: 13px; font-weight: 500; color: var(--ink-2); }
.filter-options { display: flex; flex-wrap: wrap; gap: 6px; }
.filter-options .cc-btn { font-weight: 400; }
.filter-options .selected { background: var(--blue-bg); border-color: var(--blue-ln); }
.local-results { display: flex; flex-direction: column; gap: 8px; margin-top: 4px; }
.local-row { overflow-wrap: anywhere; }
.local-row b { font-weight: 500; }
.local-row p { margin: 6px 0 0; }
.local-more { align-self: center; margin-top: 8px; }
.local-legend { position: fixed; left: calc(var(--nav-w) + var(--side-w) + 16px); bottom: 16px; gap: 8px; pointer-events: none; }
.visited { background: var(--ink-2); }
.unvisited { background: var(--ink-ph); }
@media (max-width: 1199px) { .local-page { padding: 24px; } .local-legend { right: 12px; left: auto; max-width: calc(100vw - var(--nav-w) - var(--side-w) - 24px); } }
</style>
