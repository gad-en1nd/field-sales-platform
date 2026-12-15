<template>
  <div class="cc-side areas-side" :class="{ ph: phone, list: phone && list }">
  <header v-if="!phone || list"><h1 class="cc-h1"><span class="ib" v-html="ic('map', 24)" />片区</h1><div class="area-context cc-mut"><span>{{ city?.name }}</span><span>{{ weekLabel() }}</span><button v-if="phone" class="cc-btn sm back-map" @click="list = false">回地图</button></div></header>
  <div v-if="err" class="cc-empty" role="alert">{{ err }} <button class="cc-btn sm" @click="start">重试</button></div>
  <div v-else-if="!data" class="cc-empty">正在加载…</div>
  <div v-else class="areas-content">
    <div v-if="mapFailed" class="cc-sub" role="alert">部分地图数据未加载 <button class="cc-btn sm" @click="loadMap">重新加载地图</button></div>
    <div v-else-if="mapLoading" class="cc-sub" role="status">正在加载地图点位…</div>
    <div v-if="phone && !list && !sel" class="areas-hint"><span class="cc-sub">点地图上的区县看负责人</span><button class="cc-btn sm" @click="list = true">全部区县</button></div>
    <div v-if="!phone || list" class="areas-overview">
      <div class="area-summary">
        <span><b>{{ assigned }}</b> / {{ data.districts.length }} 区县已分配</span><span><b>{{ people }}</b> 位销售</span>
        <span v-if="unassigned.length" class="cc-tag org unassigned-note"><b>{{ unassigned.length }}</b> 个区县未分配{{ unCoop ? `，其中 ${unCoop} 家已合作门店没人负责` : "" }}</span>
      </div>
      <div class="sales-team">
        <div v-for="t in data.team" :key="t.code" class="team-person">
          <span class="person-avatar">{{ t.avatarChar || t.name[0] }}</span>
          <div><b>{{ t.name }}</b>
            <div class="cc-sub">{{ t.districts.length ? `${t.districts.map(dname).join("、")}  门店 ${t.stores}` : "还没有片区，在下面的区县里指派" }}</div>
            <a v-if="!t.hasAccount" class="cc-btn txt sm account-link" @click="router.push({ path: '/ops/admin', query: { tab: 'acct', open: t.code } })">未开号，去开号</a>
          </div>
        </div>
        <template v-if="data.canEdit">
          <button v-if="newName == null" class="cc-btn" @click="startAdd"><span v-html="ic('plus', 14)" />新增销售</button>
          <div v-else class="team-person">
            <input class="cc-input name-input" ref="nameInput" v-model="newName" placeholder="姓名" maxlength="20" @keydown.enter="saveSales" @keydown.esc="newName = null">
            <button class="cc-btn pri" :disabled="busy" @click="saveSales">添加</button><button class="cc-btn txt" @click="newName = null">取消</button>
          </div>
        </template>
      </div>
    </div>

    <div v-for="d in shown" :key="d.code" class="cc-card click area-row" :class="{ on: sel === d.code }" @click="rowClick(d.code)">
      <span class="area-swatch" :style="{ background: d.owner?.color ?? GRAY }" />
      <div>
        <div class="area-name">{{ d.name }}</div>
        <div class="area-metrics cc-sub"><span>门店 {{ d.stores }}</span><span>已合作 {{ d.coop }}</span><span v-if="d.warn" class="supply-alert"><i class="cc-dot red" />保供预警 {{ d.warn }}</span><span v-if="d.owner">本周 {{ d.weekStops }} 站</span></div>
      </div>
      <div class="area-owner" @click.stop>
        <span class="person-avatar">{{ d.owner ? d.owner.avatarChar || d.owner.name[0] : "?" }}</span>
        <select class="cc-select" v-if="data.canEdit" :value="ask?.district === d.code ? ask.to ?? '' : d.owner?.code ?? ''" :aria-label="`${d.name}的负责人`" @change="pick(d, ($event.target as HTMLSelectElement).value)">
          <option value="">未分配</option>
          <option v-for="t in data.team.filter((x) => x.status === '在职' || x.code === d.owner?.code)" :key="t.code" :value="t.code">{{ t.name }}</option>
        </select>
        <template v-else>{{ d.owner?.name ?? "未分配" }}</template>
      </div>
      <div v-if="ask?.district === d.code" class="handover-confirm cc-warn" @click.stop>
        改给 <b>{{ sn(ask.toName) }}</b>：
        <button class="cc-btn pri" :disabled="busy" @click="go('下周一')">下周一（{{ nextMd }}）生效</button>
        <button class="cc-btn" :disabled="busy" @click="go('立即')">立即生效</button>
        <button class="cc-btn txt" @click="ask = null">取消</button>
        <span v-if="d.owner" class="cc-sub">立即生效：{{ d.owner.name }}本周没跑的卡当场{{ ask.to ? "转过去" : "失效" }}，离职等紧急情况用</span>
      </div>
      <div v-else-if="d.pending" class="handover-status cc-warn" @click.stop>
        {{ md(new Date(d.pending.effectiveAt)) }} 起归 {{ sn(d.pending.to?.name) }}，本周照常
        <button class="cc-btn" @click="sheet = d.pending.code">交接清单</button>
        <button class="cc-btn txt" :disabled="busy" @click="cancel(d.pending.code)">撤销</button>
      </div>
      <div v-else-if="d.recent" class="handover-status cc-warn" @click.stop>
        本周 {{ hm(d.recent.at) }} <template v-if="!d.recent.from">交给 {{ d.recent.to?.name }}（原来未分配）</template>
        <template v-else-if="!d.recent.to">从 {{ d.recent.from.name }} 改为未分配</template>
        <template v-else>从 {{ d.recent.from.name }} 交给 {{ d.recent.to.name }}，转了 {{ d.recent.movedCards }} 张卡</template>
        <button class="cc-btn" @click="sheet = d.recent.code">交接清单</button>
      </div>
    </div>
  </div>
  <!-- 手机地图上选中区县：下一步是看这位销售的计划；改负责人在“全部区县”列表里 -->
  <section v-if="phone && !list && selArea" class="ph-sign ar-sign">
    <div class="eb">区县 · 门店 {{ selArea.stores }} · 已合作 {{ selArea.coop }}<template v-if="selArea.warn"> · <i class="ph-dot" /> 保供预警 {{ selArea.warn }}</template></div>
    <div class="top"><span class="nm">{{ selArea.name }}</span><button class="go" aria-label="关闭" @click="select(selArea.code)" v-html="ic('x', 22)" /></div>
    <div v-if="selArea.pending" class="sub">{{ md(new Date(selArea.pending.effectiveAt)) }} 起归 {{ sn(selArea.pending.to?.name) }}</div>
    <div class="bot"><span class="sub">{{ selArea.owner ? `${selArea.owner.name} · 本周 ${selArea.weekStops} 站` : "未分配" }}</span><span class="sp" />
      <button class="ar-all" @click="list = true">全部区县</button>
      <button class="cta" :disabled="!selArea.owner" @click="router.push({ path: '/ops/plan', query: { sp: selArea.owner?.code } })">看计划</button></div>
  </section>
  <Teleport to="body"><div v-if="phone && !list && data" class="areas-legend-ph">
    <span v-for="t in data.team.filter((x) => x.districts.length)" :key="t.code"><i :style="{ background: t.color ?? GRAY }" />{{ t.name }}</span><span><i :style="{ background: GRAY }" />未分配</span>
  </div></Teleport>
  <HandoverSheet v-if="sheet" :code="sheet" @close="sheet = null" />
  </div>
</template>

<script setup lang="ts">
import { usePhone } from "@/phone";
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import { api, cityRead } from "@/api/client";
import HandoverSheet from "@/components/HandoverSheet.vue";
import { type MapArea, type MapDot, useMap } from "@/map";
import { city } from "@/session";
import { esc, hm, ic, md, showToast } from "@/ui";
import { weekLabel } from "@/week";
import { ACTIVE_COOP } from "@shared/tags";

type Sp = { code: string; name: string; color: string | null; avatarChar: string | null };
type Area = {
  code: string; name: string; center: [number, number] | null; owner: Sp | null; stores: number; coop: number; warn: number; weekStops: number;
  pending: { code: string; to: Sp | null; effectiveAt: string } | null;
  recent: { code: string; from: Sp | null; to: Sp | null; at: string; movedCards: number } | null;
};
type Areas = { month: string | null; weekMonday: string; nextMonday: string; canEdit: boolean; districts: Area[]; team: (Sp & { status: string; hasAccount: boolean; districts: string[]; stores: number })[] };
type Geo = { id: number; code: string; center: [number, number] | null; boundary: [number, number][][] | null };
type Store = { code: string; name: string; lng: number | null; lat: number | null; status: string; scale: string | null; districtId: number | null; coop: string | null };

// 新增的销售依次取色；未分配一律灰
const SCOL = ["#c1924a", "#a07cc5", "#7d8fa0", "#5b9bd5", "#b07a8f", "#6f9a5b"], GRAY = getComputedStyle(document.documentElement).getPropertyValue("--t-gry").trim();
const sn = (n: string | null | undefined) => n ?? "（未分配）";

const router = useRouter();
const { layers, fit } = useMap();
const data = ref<Areas | null>(null), geo = shallowRef<Geo[]>([]), stores = shallowRef<Store[]>([]), err = ref("");
const sel = ref<string | null>(null), sheet = ref<string | null>(null), busy = ref(false);
// 手机：整屏地图 + 底部只放选中的区县；“全部区县”切到整页列表
const phone = usePhone(), list = ref(false);
const selArea = computed(() => data.value?.districts.find((d) => d.code === sel.value) ?? null);
const shown = computed(() => !data.value || (phone.value && !list.value) ? [] : data.value.districts);
const ask = ref<{ district: string; to: string | null; toName: string | null } | null>(null);
const newName = ref<string | null>(null), nameInput = ref<HTMLInputElement>();

const assigned = computed(() => data.value!.districts.filter((d) => d.owner).length);
const unassigned = computed(() => data.value!.districts.filter((d) => !d.owner));
const unCoop = computed(() => unassigned.value.reduce((t, d) => t + d.coop, 0));
const people = computed(() => new Set(data.value!.districts.map((d) => d.owner?.code).filter(Boolean)).size);
const nextMd = computed(() => md(new Date(`${data.value!.nextMonday}T00:00:00`)));
const dname = (code: string) => data.value!.districts.find((d) => d.code === code)?.name ?? code;

async function load() {
  const c = city.value!.code;
  data.value = await api.get<Areas>("/ops/areas", { city: c });
}
// 负责人列表不等全市门店。并行取区界，区界到达后再取点位，允许单独重试。
const mapLoading = ref(false), mapFailed = ref(false);
let alive = true;
onBeforeUnmount(() => { alive = false; });
async function loadMap() {
  if (mapLoading.value || !city.value) return;
  const c = city.value.code;
  mapLoading.value = true;
  mapFailed.value = false;
  try {
    const areas = await cityRead<Geo[]>("/districts", c);
    if (!alive) return;
    geo.value = areas;
    const list = await cityRead<Store[]>("/stores", c, "map");
    if (alive) stores.value = list;
  } catch { mapFailed.value = true; }
  finally { mapLoading.value = false; }
}
async function start() {
  err.value = "";
  if (!city.value) { err.value = "暂无可用城市"; return; }
  void loadMap();
  try { await load(); }
  catch (e) { err.value = (e as Error).message; }
}
onMounted(start);

// 地图：区界按负责人上色（未分配虚线），已合作门店画大点，点区县选中、点门店进详情
function drawMap() {
  if (!data.value) return;
  const byCode = new Map(data.value.districts.map((d) => [d.code, d]));
  layers.areas = geo.value.filter((g) => g.boundary && byCode.has(g.code)).map((g): MapArea => {
    const d = byCode.get(g.code)!, col = d.owner?.color ?? GRAY;
    return {
      code: g.code, rings: markRaw(g.boundary!), center: g.center, interactive: true,
      color: col, weight: sel.value === g.code ? 3 : 1.5, dash: d.owner ? null : "5 5", fillOpacity: d.owner ? 0.12 : 0.05,
      label: `${d.name} ${d.owner?.name ?? "未分配"}`,
    };
  });
}
function drawDots() {
  if (!data.value) return;
  const codeOf = new Map(geo.value.map((g) => [g.id, g.code]));
  const colorOf = new Map(data.value.districts.map((d) => [d.code, d.owner?.color ?? GRAY]));
  const color = getComputedStyle(document.documentElement).getPropertyValue("--surface").trim();
  layers.dots = markRaw(stores.value.filter((s) => s.lng != null && s.lat != null && ["在营", "疑似关店"].includes(s.status))
    .filter((s) => s.scale !== "全国连锁" || ACTIVE_COOP.includes(s.coop ?? "")) // 没合作的全国连锁不画
    .map((s): MapDot => {
      const on = ACTIVE_COOP.includes(s.coop ?? ""), col = colorOf.get(codeOf.get(s.districtId ?? -1) ?? "") ?? GRAY;
      return { id: s.code, lng: s.lng!, lat: s.lat!, radius: on ? 4.5 : 2.5, weight: on ? 1.2 : 0.3, color, fillColor: col, fillOpacity: on ? 1 : 0.5, tooltip: s.name };
    }));
}
watch([data, sel, geo], drawMap);
watch([data, stores, geo], drawDots);
// 区界和负责人并行到达，等两者就绪后只定位一次，避免点位返回后打断用户操作。
watch(() => !!data.value && !!geo.value.length, (ready) => {
  if (!ready) return;
  const selected = geo.value.find((g) => g.code === sel.value);
  if (selected?.boundary) fit(selected.boundary.flat(), 13); else fit();
}, { once: true });
layers.onArea = (code) => select(code);
layers.onDot = (code) => router.push(`/ops/store/${code}`);

function rowClick(code: string) {
  if (!phone.value) return select(code);
  if (list.value) { list.value = false; sel.value = null; select(code); }
}
function select(code: string) {
  sel.value = sel.value === code ? null : code;
  const g = geo.value.find((x) => x.code === code);
  if (sel.value && g?.boundary) fit(g.boundary.flat(), 13); else fit();
}

function pick(d: Area, to: string) {
  const code = to || null;
  sel.value = d.code;
  ask.value = code === (d.owner?.code ?? null) ? null : { district: d.code, to: code, toName: data.value!.team.find((t) => t.code === code)?.name ?? null };
}
async function go(mode: "下周一" | "立即") {
  const q = ask.value!, d = data.value!.districts.find((x) => x.code === q.district)!;
  busy.value = true;
  try {
    const r = await api.post<{ status: string; movedCards: number }>("/ops/handovers", { district: q.district, to: q.to, mode });
    ask.value = null;
    await load();
    const to = q.to ? `改由 ${esc(q.toName)} 负责` : "改为未分配";
    showToast(r.status === "已撤销" ? `${esc(d.name)} 改回原负责人，已撤销没生效的那次交接`
      : mode === "立即" ? `${esc(d.name)} 已${to}${q.to ? `，转过去 ${r.movedCards} 张卡` : "，原负责人没跑的卡失效"}`
      : `${esc(d.name)} ${nextMd.value} 起${to}；本周计划照常`);
  } catch (e) { showToast(esc((e as Error).message)); } finally { busy.value = false; }
}
async function cancel(code: string) {
  busy.value = true;
  try { await api.post(`/ops/handovers/${code}/cancel`); await load(); showToast("已撤销这次交接"); }
  catch (e) { showToast(esc((e as Error).message)); } finally { busy.value = false; }
}

async function startAdd() { newName.value = ""; await nextTick(); nameInput.value?.focus(); }
async function saveSales() {
  const n = (newName.value ?? "").trim();
  if (!n) return showToast("先填姓名");
  if (data.value!.team.some((t) => t.name === n)) return showToast(`已经有「${esc(n)}」了`);
  busy.value = true;
  try {
    const color = SCOL[data.value!.team.length % SCOL.length];
    await api.post("/admin/salespersons", { city: city.value!.code, name: n, color });
    newName.value = null;
    await load();
    showToast(`已新增「${esc(n)}」，在下面的区县里给 ${esc(n)} 指派片区`);
  } catch (e) { showToast(esc((e as Error).message)); } finally { busy.value = false; }
}
</script>

<style scoped>
.areas-side > * { flex-shrink: 0; }
.areas-side { flex: 1; min-height: 0; overflow-y: auto; padding: 32px 24px; }
.area-context { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 2px; }
.area-summary { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; color: var(--ink-2); }
.area-summary b { color: var(--ink); font-size: 16px; font-weight: 600; }
.area-summary .unassigned-note { white-space: normal; height: auto; min-height: 22px; }
.area-summary .unassigned-note b { color: inherit; font: inherit; }
.sales-team { display: flex; flex-direction: column; align-items: flex-start; margin-top: 12px; }
.team-person { display: flex; align-items: center; gap: 10px; min-height: 44px; width: 100%; }
.team-person b { font-weight: 500; }
.person-avatar { display: inline-grid; place-items: center; width: 28px; height: 28px; flex: none; border-radius: 50%; background: var(--act); font-size: 13px; font-weight: 500; }
.sales-team > .cc-btn { margin-top: 8px; }
.account-link { padding: 0; }
.name-input { min-width: 0; width: 120px; }
.areas-overview { margin-bottom: 20px; }
.area-row { display: grid; grid-template-columns: 12px minmax(0, 1fr) auto; gap: 12px; align-items: center; padding: 12px 8px; border: 0; border-top: 1px solid var(--ln); border-radius: 0; }
.area-row.on { box-shadow: inset 0 0 0 1px var(--blue-ln); }
.area-name { font-weight: 500; }
.area-swatch { width: 12px; height: 12px; border-radius: 3px; opacity: .55; }
.area-metrics { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; }
.supply-alert { display: inline-flex; align-items: center; gap: 6px; }
.supply-alert .cc-dot { width: 6px; height: 6px; }
.area-owner { display: flex; align-items: center; gap: 6px; padding: 0 8px; min-height: 34px; border: 1px solid var(--ln-2); border-radius: 8px; background: var(--surface); font-size: 13px; }
.area-owner .person-avatar { width: 20px; height: 20px; }
.area-owner select { height: 32px; padding: 0; border: 0; border-radius: 0; background: transparent; font-size: 13px; max-width: 108px; }
.handover-status, .handover-confirm { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 8px 10px; font-size: 13px; }
.handover-status .cc-btn { height: 28px; padding: 0 8px; border-radius: 4px; }
.handover-status .cc-btn:first-of-type { margin-left: auto; }
.areas-hint { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ar-sign .go :deep(svg.i) { width: 22px; height: 22px; }
.ar-sign .ar-all { height: 40px; padding: 0 6px; border: 0; background: none; font: inherit; font-size: 14px; color: var(--sign-dim); cursor: pointer; }
.areas-side.ph:has(.ar-sign) { padding: 0; background: none; }
.back-map { margin-left: auto; }
.areas-side.ph { padding: 14px; }
.areas-side.ph .area-row { border-top: 0; padding: 4px 0; box-shadow: none; }
.areas-side.ph .area-row .area-name { font-size: 17px; font-weight: 600; }
.areas-side.ph.list { padding: 16px; }
.areas-side.ph.list .area-row { border-top: 1px solid var(--ln); padding: 12px 0; }
.areas-side.ph .handover-confirm .cc-btn, .areas-side.ph .handover-status .cc-btn { height: 40px; }
.areas-side.ph .area-owner select { font-size: 16px; max-width: 140px; }
:global(.areas-legend-ph) { position: fixed; z-index: 1050; top: calc(12px + env(safe-area-inset-top)); left: 12px; right: 12px; display: flex; flex-wrap: wrap; gap: 6px; pointer-events: none; }
:global(.areas-legend-ph span) { height: 32px; padding: 0 12px; border-radius: 16px; background: var(--surface); box-shadow: 0 1px 6px rgba(0,0,0,.16); display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 500; }
:global(.areas-legend-ph i) { width: 10px; height: 10px; border-radius: 3px; opacity: .7; }
@media (max-width: 1199px) {
  .areas-side { padding: 24px 16px; }
  .area-row { column-gap: 8px; }
  .area-owner { grid-column: 2; justify-self: start; }
  .area-metrics { gap: 2px 8px; }
}
</style>
