<template>
  <div class="cc-page biz-page"><div class="cc-in">
    <header><h1 class="cc-h1"><span class="ib" v-html="ic('pie', 24)" />经营画像</h1><div class="cc-sub">{{ city?.name }}市 {{ per }} 终端正向供货</div></header>
  <div v-if="err" class="cc-empty">{{ err }}</div>
  <div v-else-if="!d" class="cc-empty">正在加载…</div>
  <div v-else-if="!d.end" class="cc-empty">还没有导入对账单</div>
  <div v-else class="biz-content">
    <div class="cc-stats" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      <div class="cc-stat"><div class="k">终端正向供货</div><div class="v">{{ wan(d.termPos).replace("¥", "") }}</div><div class="d">{{ d.nCust }} 个终端客户</div></div>
      <div class="cc-stat"><div class="k">奶制品占供货额</div><div class="v">{{ d.milk?.share ?? 0 }}%</div><div class="d">毛利率 {{ d.milk?.margin ?? 0 }}%</div></div>
      <div class="cc-stat"><div class="k">月均用奶中位数</div><div class="v">{{ d.q ? `${d.q.p50} 箱` : "—" }}</div><div class="d">{{ d.q ? `按箱计 ${d.nBox} 家 P90 ${d.q.p90} 箱` : "没有按箱计的客户" }}</div></div>
      <div class="cc-stat"><div class="k">只买奶、不买辅料</div><div class="v">{{ d.nMilkOnly }}</div><div class="d">买奶的 {{ d.nMilk }} 家里</div></div>
    </div>
    <div class="biz-columns">
      <div>
        <div class="cc-box biz-box"><div class="cc-sechd"><h2 class="cc-h2">品类：供货额与利润</h2></div><MixBars :rows="d.mix" /></div>
        <div class="cc-box biz-box"><div class="cc-sechd"><h2 class="cc-h2">业态渗透率</h2><span class="cc-sub">已对上高德门店 {{ d.nBizMatched }} 家</span></div>
          <div class="biz-table-wrap"><table class="cc-tb"><thead><tr><th>业态</th><th class="r">客户</th><th class="r">牛奶</th><th class="r">咖啡豆</th><th class="r">辅料</th></tr></thead><tbody>
            <tr><td class="nm">全部终端</td><td class="r">{{ d.nCust }}</td><td class="r"><b>{{ share(d.nMilk, d.nCust) }}</b></td><td class="r">{{ share(d.nBean, d.nCust) }}</td><td class="r">{{ share(d.nAux, d.nCust) }}</td></tr>
            <tr v-for="b in d.byBiz" :key="b.k"><td>{{ b.k }}</td><td class="r">{{ b.n }}</td><td class="r">{{ Math.round(b.milk) }}%</td><td class="r">{{ Math.round(b.bean) }}%</td><td class="r">{{ Math.round(b.aux) }}%</td></tr>
          </tbody></table></div>
        </div>
      </div>
      <div>
        <div class="cc-box biz-box"><div class="cc-sechd"><h2 class="cc-h2">一家终端客户每月用多少奶</h2><span class="cc-sub">按箱计 {{ d.nBox }} 家</span></div>
          <div v-if="d.q" class="biz-quantiles"><div class="ln" /><div class="bx" :style="{ left: X(d.q.p25), width: `calc(${X(d.q.p75)} - ${X(d.q.p25)})` }" />
            <div class="md" :style="{ left: X(d.q.p50) }" /><div class="md neutral" :style="{ left: X(d.q.p90) }" />
            <div class="md neutral" :style="{ left: X(d.q.p25) }" /><div class="md neutral" :style="{ left: X(d.q.p75) }" />
            <span v-for="[l, v, dn] in qs" :key="l" class="lb" :class="{ dn }" :style="{ left: X(v) }">{{ l }} {{ v }} 箱</span>
          </div>
        </div>
        <div class="cc-box biz-box"><div class="cc-sechd"><h2 class="cc-h2">区域分布</h2><span class="cc-sub">保供预警、用量下滑截至 {{ d.end }}</span></div>
          <div class="biz-table-wrap"><table class="cc-tb"><thead><tr><th>区域</th><th class="r">客户</th><th class="r">供货额</th><th class="r">占比</th><th class="r">保供预警</th><th class="r">用量下滑</th></tr></thead><tbody>
            <tr><td class="nm">全部终端</td><td class="r">{{ d.nCust }}</td><td class="r">{{ yuan(d.termPos) }}</td><td class="r">100%</td><td class="r"><Warn :n="d.warn" /></td><td class="r" :class="{ zero: !d.drop }">{{ d.drop }}</td></tr>
            <tr v-for="x in d.byDistrict" :key="x.k"><td>{{ x.k }}</td><td class="r">{{ x.n }}</td><td class="r">{{ yuan(x.amt) }}</td><td class="r">{{ x.share > 0 && x.share < 0.5 ? "<1" : Math.round(x.share) }}%</td><td class="r"><Warn :n="x.warn" /></td><td class="r" :class="{ zero: !x.drop }">{{ x.drop }}</td></tr>
          </tbody></table></div>
        </div>
      </div>
    </div>
    <template v-if="f && f.months.length > 1">
      <StatusSankey :flow="f" :city-name="city?.name ?? ''" @open="open" />
      <CustomerMatrix :flow="f" @open="open" />
    </template>

  </div>
  </div></div>
</template>

<script setup lang="ts">
// 经营画像
import { computed, h, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { api } from "@/api/client";
import CustomerMatrix from "@/components/biz/CustomerMatrix.vue";
import type { Flow, FlowCustomer } from "@/components/biz/flow";
import StatusSankey from "@/components/biz/StatusSankey.vue";
import MixBars, { type Mix } from "@/components/MixBars.vue";
import { city } from "@/session";
import { ic, perOf, share, wan, yuan } from "@/ui";

type Q = { p25: number; p50: number; p75: number; p90: number };
type Data = {
  end: string | null; months: string[]; termPos: number; nCust: number; mix: Mix[]; milk: { share: number; margin: number } | null; q: Q | null; nBox: number;
  byDistrict: { k: string; n: number; amt: number; share: number; warn: number; drop: number }[];
  nMilk: number; nMilkOnly: number; nBean: number; nAux: number; byBiz: { k: string; n: number; milk: number; bean: number; aux: number }[]; nBizMatched: number;
  stable: number; warn: number; drop: number; boost: number; medBox: number | null; medAmtMulti: number | null; medAmtMilkOnly: number | null;
};
// 保供预警数：灰字加红点，0 不加点
const Warn = (p: { n: number }) => (p.n ? h("span", { class: "wn" }, [h("span", { class: "cc-dot red" }), String(p.n)]) : h("span", { class: "zero" }, "0"));
Warn.props = ["n"];
const d = ref<Data | null>(null), f = ref<Flow | null>(null), err = ref("");
const router = useRouter();
const open = (c: FlowCustomer) => router.push(c.store ? `/ops/store/${c.store}` : `/ops/biz/customer/${c.code}`);
const per = computed(() => perOf(d.value?.months ?? []));
const X = (v: number) => `${(v / ((d.value?.q?.p90 ?? 1) * 1.2)) * 100}%`;
const qs = computed(() => { const q = d.value?.q; return q ? [["P25", q.p25, true], ["中位", q.p50, false], ["P75", q.p75, true], ["P90", q.p90, false]] as [string, number, boolean][] : []; });
watch(() => city.value?.code, async (c) => {
  if (!c) return;
  try { [d.value, f.value] = await Promise.all([api.get<Data>("/ops/data/biz", { city: c }), api.get<Flow>("/ops/data/biz/flow", { city: c })]); } catch (e) { err.value = (e as Error).message; }
}, { immediate: true });
</script>

<style scoped>
.biz-page { overflow-y: auto; min-height: 0; padding: 32px; }
.biz-page > .cc-in { max-width: none; gap: 16px; }
.biz-content { display: flex; flex-direction: column; gap: 20px; min-width: 0; }
.biz-columns { display: grid; grid-template-columns: 1fr 1fr; align-items: stretch; gap: 12px; }
.biz-columns > div { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.biz-columns > div > .biz-box:last-child { flex: 1; }
.biz-box { padding: 16px; min-width: 0; }
.biz-box .cc-sechd { flex-wrap: wrap; margin-bottom: 8px; }
.biz-table-wrap { overflow-x: auto; }
.cc-tb { min-width: 380px; font-size: 13px; }
.cc-tb td { padding-top: 6px; padding-bottom: 6px; }
.cc-tb tbody tr:last-child td { border-bottom: 0; }
.cc-tb th, .cc-tb td { white-space: nowrap; }
.nm { font-weight: 500; }
:deep(.wn) { display: inline-flex; align-items: center; gap: 6px; }
:deep(.wn .cc-dot) { width: 6px; height: 6px; }
.zero, :deep(.zero) { color: var(--ink-2); }
.biz-quantiles { position: relative; height: 64px; margin: 12px 12px 0; }
.biz-quantiles .ln { position: absolute; top: 30px; left: 0; right: 0; height: 2px; background: var(--ln-2); }
.biz-quantiles .bx { position: absolute; top: 21px; height: 20px; background: var(--t-blue-bg); border-radius: 0; }
.biz-quantiles .md { position: absolute; top: 17px; width: 2px; height: 28px; background: var(--blue); }
.biz-quantiles .md.neutral { background: var(--ink-2); }
.biz-quantiles .lb { position: absolute; top: 0; transform: translateX(-50%); font-size: 13px; color: var(--ink-2); white-space: nowrap; }
.biz-quantiles .lb.dn { top: 48px; }
@media (max-width: 1199px) { .biz-page { padding: 24px; } .cc-stats { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; } }
@media (max-width: 900px) { .biz-columns { grid-template-columns: minmax(0, 1fr); } }
</style>
