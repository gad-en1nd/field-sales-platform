<template>
  <div class="cc-page resale-page"><div class="cc-in">
    <header><h1 class="cc-h1"><span class="ib" v-html="ic('arrowLR', 24)" />二批与内部往来</h1><div class="cc-sub">{{ city?.name }}市 {{ per }} 收货在{{ city?.name }}</div></header>
  <div v-if="err" class="cc-empty">{{ err }}</div>
  <div v-else-if="!d" class="cc-empty">正在加载…</div>
  <div v-else-if="!d.end" class="cc-empty">还没有导入对账单</div>
  <div v-else class="resale-content">
    <div class="cc-stats" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      <div class="cc-stat"><div class="k">合计供货</div><div class="v">{{ wan(d.total).replace("¥", "") }}</div><div class="d">{{ per }}</div></div>
      <div v-for="x in d.split" :key="x.k" class="cc-stat"><div class="k">{{ x.k }}</div><div class="v">{{ wan(x.amt).replace("¥", "") }}</div><div class="d">{{ x.n }} 个客户 占 {{ x.share }}%</div></div>
    </div>
    <div><div class="cc-sechd"><h2 class="cc-h2">按交易关系拆分</h2><span class="cc-sub">终端净额含退款售后 {{ yuan(d.termRefund) }}</span></div>
      <div class="resale-split"><div v-for="x in d.split.filter((s) => s.share > 0)" :key="x.k" :style="{ width: `${x.share}%`, background: C[x.k], color: 'var(--ink)' }">{{ x.share >= 4 ? `${x.k} ${x.share}%` : "" }}</div></div>
      <div class="resale-legend cc-sub"><span v-for="k in K" :key="k" ><i :style="{ background: C[k] }" />{{ k }}</span></div>
      <div class="resale-months">
        <template v-for="m in d.byMonth" :key="m.m">
          <span>{{ +m.m.slice(5) }} 月</span>
          <div class="resale-bar" :style="{ width: `${Math.max(tot(m) / mx * 100, 1)}%` }"><i v-for="k in K" :key="k" :style="{ flex: m[k] || 0, background: C[k] }" /></div>
          <em>{{ yuan(tot(m)) }}</em>
        </template>
      </div>
    </div>
    <div class="resale-columns">
      <div class="cc-box resale-box"><div class="cc-sechd"><h2 class="cc-h2">二批的品类与毛利</h2></div><MixBars v-if="d.resaleMix.length" :rows="d.resaleMix" /><div v-else class="cc-empty">没有二批供货</div></div>
      <div class="cc-tip resale-questions"><div class="cc-sechd"><span v-html="ic('lightbulb')" /><h2 class="cc-h2">可继续分析的方向</h2></div><div><ol>
        <li><b>渠道覆盖</b>：当前有 {{ d.resale.length }} 家二批，其下游门店与{{ city?.name }}终端客户是否重叠尚无数据。</li>
        <li v-if="d.resale.length"><b>客户集中度</b>：最大一家二批（{{ d.resale[0]!.name }}）占二批供货的 {{ share(d.resale[0]!.amt, rt) }}。</li>
        <li><b>渠道毛利率</b>：二批整体毛利率 {{ rt ? `${(d.resale.reduce((s, r) => s + r.gp, 0) / rt * 100).toFixed(1)}%` : "—" }}，终端奶制品 {{ d.milkMargin != null ? `${d.milkMargin}%` : "—" }}。</li>
      </ol></div></div>
    </div>
    <section v-for="[h, , rows] in tables" :key="h"><div class="cc-sechd"><h2 class="cc-h2">{{ h }} <span class="n">{{ rows.length }} 家</span></h2></div>
      <div class="resale-table-wrap"><table class="cc-tb">
        <thead><tr><th>客户</th><th>账套</th><th class="r">{{ per }}供货</th><th class="r">毛利率</th><th>主要品类</th><th>主要产品</th><th>备注</th></tr></thead>
        <tbody>
          <tr v-for="r in rows" :key="r.name"><td class="nm">{{ r.name }}</td><td class="nw">{{ r.acct }}</td><td class="r">{{ yuan(r.amt) }}</td>
            <td class="r">{{ r.amt ? `${(r.gp / r.amt * 100).toFixed(1)}%` : "—" }}</td><td class="nw">{{ r.cat.join("、") }}</td><td class="wrap">{{ r.top.join("、") }}</td><td class="s2">{{ r.note }}</td></tr>
          <tr v-if="!rows.length"><td colspan="7" class="cc-empty">没有</td></tr>
        </tbody>
      </table></div>
    </section>

  </div>
  </div></div>
</template>

<script setup lang="ts">
// 二批与内部往来
import { computed, ref, watch } from "vue";
import { api } from "@/api/client";
import MixBars, { type Mix } from "@/components/MixBars.vue";
import { city } from "@/session";
import { ic, perOf, share, wan, yuan } from "@/ui";

type Row = { name: string; acct: string; amt: number; gp: number; cat: string[]; top: string[]; note: string };
type M = { m: string; 终端: number; 二批: number; 内部往来: number };
type Data = { end: string | null; months: string[]; total: number; split: { k: "终端" | "二批" | "内部往来"; n: number; amt: number; share: number }[]; byMonth: M[]; outAmt: number;
  termRefund: number; termPos: number; resaleMix: Mix[]; milkMargin: number | null; resale: Row[]; internal: Row[] };
const K = ["终端", "二批", "内部往来"] as const;
const C: Record<string, string> = { 终端: "var(--blue)", 二批: "#6ca2c1", 内部往来: "#adcbdd" };
const d = ref<Data | null>(null), err = ref("");
const per = computed(() => perOf(d.value?.months ?? []));
const tot = (m: M) => K.reduce((s, k) => s + (m[k] || 0), 0);
const mx = computed(() => Math.max(1, ...(d.value?.byMonth ?? []).map(tot)));
const rt = computed(() => (d.value?.resale ?? []).reduce((s, r) => s + r.amt, 0));
const rMon = computed(() => (d.value?.byMonth ?? []).filter((m) => m.二批 > 0).map((m) => `${+m.m.slice(5)} 月`).join("、"));
const tables = computed(() => d.value ? [
  ["二批名单", "二批 = 把货原样转卖给别的店，由人工确认", d.value.resale],
  ["内部往来名单", "分公司、自有主体、自用、展会，以及按结算方式判为内部抵账的行", d.value.internal],
] as [string, string, Row[]][] : []);
watch(() => city.value?.code, async (c) => {
  if (!c) return;
  try { d.value = await api.get<Data>("/ops/data/resale", { city: c }); } catch (e) { err.value = (e as Error).message; }
}, { immediate: true });
</script>

<style scoped>
.resale-page { overflow-y: auto; min-height: 0; padding: 32px; }
.resale-page > .cc-in { max-width: none; gap: 16px; }
.resale-content { display: flex; flex-direction: column; gap: 24px; min-width: 0; }
.resale-split { display: flex; height: 24px; overflow: hidden; border-radius: 4px; }
.resale-split > div { display: flex; align-items: center; padding: 0 8px; min-width: 0; box-sizing: border-box; white-space: nowrap; font-size: 13px; font-weight: 600; }
.resale-legend { display: flex; gap: 12px; margin: 8px 0 12px; }
.resale-legend > span { display: inline-flex; align-items: center; gap: 6px; }
.resale-legend i { width: 10px; height: 10px; border-radius: 2px; }
.resale-months { display: grid; grid-template-columns: 40px minmax(0, 1fr) 100px; align-items: center; gap: 8px 12px; font-size: 13px; }
.resale-months > span { color: var(--ink-2); }
.resale-months em { font-style: normal; text-align: right; }
.resale-bar { display: flex; height: 12px; overflow: hidden; border-radius: 2px; }
.resale-bar i { min-width: 0; }
.resale-columns { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-items: stretch; }
.resale-box { padding: 16px; min-width: 0; }
.resale-questions ol { margin: 0; padding-left: 16px; }
.resale-questions li { margin: 8px 0; }
.resale-questions .cc-sechd > span { color: var(--blue); }
.resale-table-wrap { overflow-x: auto; }
.resale-table-wrap .cc-tb { min-width: 760px; }
.nm { font-weight: 500; }
.wrap { min-width: 160px; }
@media (max-width: 1199px) { .resale-page { padding: 24px; } .resale-columns { grid-template-columns: 1fr; } .cc-stats { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; } }
</style>
