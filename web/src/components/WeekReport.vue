<template>
  <div class="week-report">
    <div class="cc-sub week-title">{{ title }}</div>
    <div class="week-grid">
    <section><h4>完成</h4>
    <div class="cc-kv al">
      <span>名额</span><span>{{ w.cap }} 家</span>
      <span>完成</span><span><b>{{ w.doneN }}</b> / {{ w.planN }}<span class="sub">{{ pct(w.planN ? w.doneN / w.planN : null) }}</span></span>
      <span>按泳道</span><span>{{ w.lanes.map((l) => `${LANE[l.lane]?.s ?? l.lane} ${l.done}/${l.total}`).join("  ") || "—" }}</span>
      <span>计划外</span><span>{{ w.outPlan }} 家</span>
    </div>
    </section><section><h4>质量</h4>
    <div class="cc-kv al">
      <span>待复核率</span><span>{{ pct(w.pendRate) }}</span><span>驳回</span><span>{{ w.rejected }}</span>
      <span>清单完整度</span><span>{{ pct(w.full) }}</span><span>有录音</span><span>{{ pct(w.recRate) }} 的拜访</span>
    </div>
    </section><section><h4>结果</h4>
    <div class="cc-kv al">
      <span>拜访</span><span>{{ w.visits }} 家次</span>
      <span>见到负责人</span><span>{{ w.met }}<span class="sub">{{ pct(w.visits ? w.met / w.visits : null) }}</span></span>
      <span>意向</span><span>有意向 {{ w.yes }}  约了下次 {{ w.follow }}  已拒绝 {{ w.refused }}  没见到 {{ w.absent }}</span>
      <template v-if="w.gaps.length"><span>保供预警原因</span><span>{{ tallyTxt(w.gaps) }}</span></template>
    </div>
    </section><section><h4>门店需求</h4>
    <div class="cc-kv al"><span>需求</span><span>{{ tallyTxt(w.needs) }}</span><span>现用牛奶</span><span>{{ tallyTxt(w.milk) }}</span></div>
    </section><section class="week-next"><h4>下周</h4>
    <div class="cc-kv al">
      <span>必进下周</span><span>{{ must }}</span>
      <span>回候选池</span><span>{{ w.back }} 家</span>
      <template v-if="w.follows.length"><span>约好的跟进</span><span>{{ w.follows.map((f) => `${f.store} ${md(new Date(`${f.date}T00:00:00+08:00`))}`).join("、") }}</span></template>
    </div>
    </section></div>
  </div>
</template>

<script setup lang="ts">
// 一份周报的五块。全员合并的整体周报里“必进下周”按人分开列
import { computed } from "vue";
import { md, pct } from "@/ui";
import { LANE } from "@shared/visit";

export type WeekStat = {
  cap: number; planN: number; doneN: number; outPlan: number; visits: number; lanes: { lane: string; done: number; total: number }[];
  pendRate: number | null; rejected: number; full: number | null; recRate: number | null;
  met: number; yes: number; follow: number; refused: number; absent: number;
  gaps: [string, number][]; needs: [string, number][]; milk: [string, number][];
  must: { store: string; salesperson: string }[]; back: number; follows: { store: string; date: string }[];
};
const props = defineProps<{ w: WeekStat; title: string; multi?: boolean }>();

const tallyTxt = (xs: [string, number][]) => xs.length ? xs.map(([x, n]) => `${x} ${n}`).join("  ") : "—";
const names = (xs: { store: string }[]) => xs.slice(0, 4).map((x) => x.store).join("、") + (xs.length > 4 ? ` 等 ${xs.length} 家` : "");
const must = computed(() => {
  const xs = props.w.must;
  if (!xs.length) return "无";
  if (!props.multi) return names(xs);
  return [...new Set(xs.map((x) => x.salesperson))].map((p) => `${p}：${names(xs.filter((x) => x.salesperson === p))}`).join("；");
});
</script>

<style scoped>
.week-report { min-width: 0; }
.week-title { margin-bottom: 8px; font-size: 14px; }
.week-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px 32px; padding-top: 12px; border-top: 1px solid var(--ln); }
.week-grid h4 { margin: 0 0 6px; font-size: 13px; font-weight: 500; color: var(--ink-2); }
.week-next { grid-column: 1 / -1; }
.week-grid .cc-kv > span { min-width: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
@media (max-width: 899px) { .week-grid { grid-template-columns: minmax(0, 1fr); gap: 20px; } }
</style>
