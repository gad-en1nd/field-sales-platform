<template>
  <div class="cc-side store-side">
    <div><button class="cc-btn txt back-button" @click="back"><span v-html="ic('arrowLeft')" />返回</button></div>
    <div v-if="err" class="cc-empty">{{ err }}</div>
    <div v-else-if="!s" class="cc-empty">正在加载…</div>
    <template v-else>
      <header><h1 class="cc-h1 store-title">{{ s.name }}</h1><div class="cc-tags">
        <span v-if="s.bizType" class="cc-tag">{{ BIZ_LABEL[s.bizType] ?? s.bizType }}</span>
        <span v-if="s.scale" class="cc-tag">{{ s.scale }}</span>
        <span v-if="s.coop" class="cc-tag" :class="coopClass(s.coop)">{{ displayText(COOP_LABEL[s.coop] ?? s.coop) }}</span>
        <span v-if="s.snapshot?.paused" class="cc-tag">高德标暂停营业</span>
        <span v-if="s.tags.warn" class="cc-tag red">保供预警</span><span v-if="s.tags.drop" class="cc-tag">用量下滑</span>
        <span v-if="s.status !== '在营'" class="cc-tag">{{ s.status }}{{ s.offlineReason ? ` ${s.offlineReason}` : "" }}</span>
      </div></header>
      <div v-if="s.isOps" class="plan-actions">
        <span v-if="s.outsideCity" class="cc-sub">外地店（{{ s.outsideCity }}），只用来给账本客户归类，不排计划</span>
        <span v-else-if="!s.owner" class="cc-sub">{{ s.district?.name ?? "这个区县" }}未分配销售，先在“片区”里指派</span>
        <button v-else-if="s.plan" class="cc-btn" :disabled="busy" @click="removeCard">移出{{ s.plan.spName }}的计划</button>
        <button v-else class="cc-btn pri" :disabled="busy || s.scale === '全国连锁' || !['在营', '疑似关店'].includes(s.status)" @click="addCard()"><span v-html="ic('plus', 14)" />加入{{ s.owner.name }}的本周计划</button>
        <span v-if="actMsg" class="cc-sub">{{ actMsg }}</span>
      </div>
      <section><div class="cc-sechd"><h2 class="cc-h2">为什么去</h2></div>
        <div v-if="s.plan" class="cc-tip plan-reason"><div class="reason-context cc-sub"><span>{{ LANE[s.plan.lane]?.n ?? s.plan.lane }}</span><span>{{ s.plan.weekday ? `周${DAYN[s.plan.weekday - 1]}` : "未排天" }}</span><span>{{ s.plan.status }}</span></div><div>{{ displayText(s.plan.reason) || "运营手动添加" }}</div></div>
        <div v-else class="cc-sub">不在本周计划{{ s.scale === "全国连锁" ? "：全国连锁，排除出拓新" : "" }}</div>
      </section>
      <div class="store-contact">
        <div class="contact-row"><span v-html="ic('mapPin')" /><span>{{ s.address || "—" }}</span></div>
        <div class="contact-row"><span v-html="ic('phone')" /><StorePhone :key="s.code" :code="s.code" :masked="s.snapshot?.tel" /></div>
        <div class="contact-row"><span v-html="ic('clock')" /><span><template v-if="s.snapshot?.hours">{{ s.snapshot.hours }}</template><span v-else class="cc-sub">高德未标营业时间</span></span></div>
        <div class="contact-row"><span v-html="ic('user')" /><span>{{ s.district?.name ?? "区县未知" }} 负责销售：{{ s.owner?.name ?? "未分配" }}</span></div>
      </div>
      <section><div class="cc-sechd store-section-heading"><h2 class="cc-h2">门店档案</h2><span v-if="prof.t" class="cc-sub">{{ hm(prof.t) }} {{ prof.who }} 更新</span></div>
        <div v-if="prof.rows.length" class="cc-kv"><template v-for="[k, v] in prof.rows" :key="k"><span>{{ k }}</span><span>{{ v }}</span></template></div>
        <div v-else class="cc-sub">还没人填过。打卡时在拜访清单里填，下次自动带出</div>
      </section>
      <section v-if="s.ledger"><div class="cc-sechd store-section-heading"><h2 class="cc-h2">用奶</h2><span class="cc-sub">{{ perOf(s.ledger.months) }}对账单</span></div>
        <div class="cc-kv"><span>月均用奶</span><span><b>{{ s.ledger.box.toFixed(1) }}</b> 箱</span>
          <span>最近订货</span><span>{{ s.ledger.last ?? "—" }} <template v-if="s.ledger.warn">截至 {{ s.ledger.end.slice(5).replace("-", "/") }} 已断 {{ s.ledger.gap }} 天</template><template v-else>距 {{ s.ledger.end }} {{ s.ledger.gap }} 天</template>
            <span v-if="s.ledger.drop" class="cc-tag">用量下滑</span></span></div>
        <div class="milk-bars"><div v-for="(v, i) in s.ledger.mb" :key="i" :class="{ last: i === s.ledger.mb.length - 1, zero: !v }"><em>{{ v }}</em><i :style="{ height: `${(v / mbMax) * 50}px` }" />{{ +s.ledger.months[i]!.slice(5) }} 月</div></div>
      </section>
      <section v-else><div class="cc-sechd"><h2 class="cc-h2">用奶</h2></div><div class="cc-sub">未合作，账本里没有这家店。</div></section>
      <section><div class="cc-sechd"><h2 class="cc-h2">拜访记录</h2></div>
        <ul v-if="s.visits.length" class="visit-history"><li v-for="v in s.visits" :key="v.code">
          <div class="visit-heading cc-sub"><span>{{ hm(v.serverTime) }} {{ v.salesperson }}</span><span v-if="v.reviewStatus !== '无需'" class="cc-tag" :class="{ org: v.reviewStatus === '待复核' }">{{ v.reviewStatus }}</span></div>
          <div>{{ v.result ? RESULTS[v.result as ResultKey] ?? v.result : "—" }}{{ v.note ? `：${v.note}` : "" }}</div>
        </li></ul><div v-else class="cc-sub">还没有打卡记录</div>
      </section>
      <details class="store-more"><summary>更多信息 <span v-html="ic('chevronDown', 14)" /></summary><div class="cc-kv">
        <span>品牌</span><span>{{ s.brand?.name ?? "—" }}</span><span>行政区</span><span>{{ s.outsideCity ? `外地 · ${s.outsideCity}（不上地图、不排计划）` : s.district?.name ?? "—" }}</span>
        <span>账本客户</span><span>{{ s.ledger?.customers.join("、") || "—" }}</span>
        <span>订货节奏</span><span>{{ s.ledger ? `${s.ledger.days} 个订货日${s.ledger.iv ? ` 平均 ${s.ledger.iv} 天/次` : ""} 首单 ${s.ledger.first ?? "—"}` : "—" }}</span>
        <template v-if="s.ledger?.mix"><span>品类结构</span><span>{{ mixTxt }}</span></template>
        <span>评分 / 人均</span><span>{{ s.snapshot?.rating ?? "—" }} / {{ s.snapshot?.cost != null ? `¥${s.snapshot.cost}` : "—" }}</span>
        <span>同品牌门店</span><span><template v-if="s.brand?.stores.length"><div v-for="x in s.brand.stores.slice(0, 6)" :key="x.code" class="brand-store"><a @click="go(x.code)">{{ x.name }}</a><div class="cc-tags"><span class="cc-tag">{{ x.district ?? "—" }}</span><span class="cc-tag" :class="{ grn: x.coop && x.coop.startsWith('coop_') && x.coop !== 'coop_brand' }">{{ x.coop && x.coop.startsWith("coop_") && x.coop !== "coop_brand" ? "已合作" : "未合作" }}</span></div></div></template><template v-else>—</template></span>
        <span>来源</span><span>{{ s.source === "sales_report" ? "销售上报" : "高德" }} {{ s.firstSeenMonth }} 起</span>
      </div>
        <MapView v-if="s.lng != null && s.lat != null" class="store-mini-map" still :zoom-control="false" :pins="miniPin" :fit-key="s.code" :fit-to="[[s.lng, s.lat]]" :max-zoom="17" :padding="[0, 0, 0, 0]" />
      </details>
    </template>
  </div>
</template>

<script setup lang="ts">
import { addToPlan } from "@/planAdd";
import StorePhone from "@/components/StorePhone.vue";
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api } from "@/api/client";
import MapView from "@/components/MapView.vue";
import { type MapPin, useMap } from "@/map";
import { city } from "@/session";
import { hm, ic, perOf, yuan } from "@/ui";
import { BIZ_LABEL, COOP_LABEL } from "@shared/tags";
import { DAYN, FORM_FIELDS, filled, LANE, RESULTS, type ResultKey, showVal } from "@shared/visit";

type Store = {
  code: string; name: string; bizType: string | null; address: string | null; lng: number | null; lat: number | null; status: string; scale: string | null;
  district: { code: string; name: string } | null; outsideCity: string | null; owner: { code: string; name: string } | null; coop: string | null;
  snapshot: { tel: string | null; hours: string | null; paused: boolean | null; rating: number | null; cost: number | null } | null;
  visits: { code: string; salesperson: string | null; serverTime: string; reviewStatus: string; result: string | null; note: string | null; answers: Record<string, unknown> }[];
  snapshotExtra?: never; firstSeenMonth: string; source: string; offlineReason: string | null; isOps: boolean; tags: Record<string, unknown>;
  plan: { id: number; lane: string; reason: string | null; weekday: number | null; status: string; source: string; sp: string; spName: string } | null;
  ledger: { customers: string[]; months: string[]; mb: number[]; end: string; box: number; first: string | null; last: string | null; gap: number | null; days: number; iv: number | null;
    warn: number | boolean | null; drop: boolean; boost: boolean; mix: { milk: number; coffee: number; aux: number; other: number } | null } | null;
  brand: { name: string; stores: { code: string; name: string; district: string | null; coop: string | null }[] } | null;
};
const route = useRoute(), router = useRouter();
const { layers, fit } = useMap();
const s = ref<Store | null>(null), err = ref("");

const miniPin = computed<MapPin[]>(() => s.value?.lng != null ? [{ id: s.value.code, lng: s.value.lng, lat: s.value.lat!, color: getComputedStyle(document.documentElement).getPropertyValue(s.value.tags.warn ? "--t-red" : "--pri").trim(), shape: "drop" }] : []);
function back() { if (window.history.state?.back) router.back(); else router.push("/ops/areas"); }

async function load() {
  const code = route.params.code;
  err.value = "";
  try {
    const detail = await api.get<Store>(`/stores/${code}`);
    if (route.params.code !== code) return;
    s.value = detail;
    // 大地图：只放这家店，缩放过去
    layers.pins = miniPin.value;
    if (s.value.lng != null) fit([[s.value.lng, s.value.lat!]], 16);
  } catch (e) { if (route.params.code === code) err.value = (e as Error).message; }
}
watch(() => route.params.code, () => { s.value = null; if (route.params.code) void load(); }, { immediate: true });
const go = (code: string) => router.push(`/ops/store/${code}`);
const displayText = (v: string | null | undefined) => (v ?? "").replace(/\s*·\s*/g, " ");
const coopClass = (c: string) => c === "coop_brand" ? "blue" : c === "past_coop" ? "gry" : c.startsWith("coop_") ? "grn" : "";
const mbMax = computed(() => Math.max(1, ...(s.value?.ledger?.mb ?? [])));
const mixTxt = computed(() => {
  const m = s.value?.ledger?.mix;
  if (!m) return "—";
  const t = m.milk + m.coffee + m.aux + m.other;
  if (!t) return "—";
  const p = (v: number) => `${Math.round((v / t) * 100)}%`;
  return `奶 ${p(m.milk)} 辅料 ${p(m.aux)}${m.coffee ? ` 咖啡豆 ${p(m.coffee)}` : ""}${m.other ? ` 其他 ${p(m.other)}` : ""}（期内 ${yuan(t)}）`;
});
// 门店档案：拜访清单里跨次保留的部分取最近一次填了的，加上次的需求；驳回的打卡不算
const prof = computed(() => {
  const vs = (s.value?.visits ?? []).filter((v) => v.reviewStatus !== "驳回");
  const rows: [string, string][] = [];
  let t: string | null = null, who: string | null = null;
  for (const f of FORM_FIELDS.filter((x) => x.id !== "need")) {
    const v = vs.find((x) => filled(x.answers?.[f.id]));
    if (v) { rows.push([f.n, showVal(v.answers[f.id])]); if (!t || v.serverTime > t) { t = v.serverTime; who = v.salesperson; } }
  }
  const last = vs.find((x) => x.answers && Object.keys(x.answers).length);
  if (last && filled(last.answers.need)) rows.push(["上次需求", showVal(last.answers.need)]);
  return { rows, t, who };
});
// 运营：加入 / 移出负责销售的本周计划（名额满时先确认挤掉哪张）
const busy = ref(false), actMsg = ref("");
async function addCard() {
  const st = s.value!;
  busy.value = true; actMsg.value = "";
  try { if (await addToPlan(st.code, st.owner!.code, st.name)) await load(); } finally { busy.value = false; }
}
async function removeCard() {
  const st = s.value!;
  busy.value = true; actMsg.value = "";
  try { await api.post(`/ops/plan/items/${st.plan!.id}/remove`, {}); await load(); } catch (e) { actMsg.value = (e as Error).message; } finally { busy.value = false; }
}
</script>

<style scoped>
.store-side > * { flex-shrink: 0; }
.store-side { flex: 1; min-height: 0; overflow-y: auto; padding: 24px; gap: 20px; }
.back-button { padding: 0; height: 20px; }
.store-title { display: block; overflow-wrap: anywhere; }
.plan-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: -4px; }
.store-section-heading { flex-wrap: wrap; }
.plan-reason { padding: 10px 12px; }
.reason-context { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 2px; }
.contact-row { display: grid; grid-template-columns: 16px minmax(0, 1fr); gap: 8px; align-items: start; margin-bottom: 6px; }
.contact-row > :first-child { color: var(--ink-2); line-height: 21px; display: flex; align-items: center; height: 21px; }
.cc-kv > span { overflow-wrap: anywhere; }
.milk-bars { display: flex; gap: 10px; margin-top: 10px; }
.milk-bars > div { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: 4px; height: 92px; font-size: 13px; color: var(--ink-2); }
.milk-bars em { font-style: normal; color: var(--ink); }
.milk-bars i { display: block; width: 100%; max-width: 36px; border-radius: 3px; background: var(--ln-2); }
.milk-bars .last i { background: var(--blue); }
.milk-bars .zero i { height: 2px !important; }
.visit-history { list-style: none; margin: 0; padding: 0; }
.visit-history li { padding: 8px 0; border-top: 1px solid var(--ln); }
.visit-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.store-more { padding-top: 12px; border-top: 1px solid var(--ln); }
.store-more summary { display: flex; align-items: center; gap: 8px; cursor: pointer; color: var(--ink-2); list-style: none; }
.store-more summary::-webkit-details-marker { display: none; }
.store-more[open] summary { margin-bottom: 16px; }
.store-more[open] summary :deep(svg) { transform: rotate(180deg); }
.brand-store + .brand-store { margin-top: 8px; }
.brand-store a { cursor: pointer; color: var(--ink); }
.brand-store a:hover { text-decoration: underline; }
.store-mini-map { height: 160px; overflow: hidden; border-radius: 8px; margin-top: 16px; background: var(--map-bg); }
@media (max-width: 1199px) { .store-side { padding: 24px 16px; } }
</style>
