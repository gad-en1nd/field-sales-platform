<template>
  <div class="cc-card click fin-card" role="button" tabindex="0" @keydown.enter="emit('pick', r.key)" @keydown.space.prevent="emit('pick', r.key)" :class="{ on: on || selected }" @click="emit('pick', r.key)">
    <div class="fin-card-heading"><b>{{ r.name }}</b><span class="cc-sub">{{ r.district || "区县未写" }}</span>
      <label v-if="selectable" class="fin-pick" @click.stop @keydown.stop><input type="checkbox" :checked="selected" :aria-label="`选 ${r.name}`" @change="emit('select', r.key)" />选这张</label></div>
    <div v-if="chips.length" class="cc-tags"><span v-for="(c, i) in chips" :key="i" class="cc-tag" :class="c.cls" :title="c.title">{{ c.t }}</span></div>
    <div class="fin-card-body"><MonthBars :mon="r.mon" :months="months" /><div class="fin-total">{{ yuan(r.amt) }}<span>订货 {{ r.days }} 天 最后 {{ r.last?.slice(5) ?? "—" }}</span></div></div>
    <div v-if="r.merged?.length" class="cc-sub fin-alias">含账本写法：{{ r.alias.join("、") }}</div>
    <div class="fin-cats"><template v-for="(n, k) in FIN_CATS" :key="n"><span class="k" :style="{ '--c': CC[k] }">{{ n }}</span><span>{{ yuan(r.cat[k]!) }}</span><em>{{ share(r.cat[k]!, r.amt) }}</em></template></div>
  </div>
</template>

<script setup lang="ts">
// 财务信息的一张门店卡
import { computed } from "vue";
import MonthBars from "@/components/MonthBars.vue";
import { FIN_CC, share, yuan } from "@/ui";
import { FIN_CATS } from "@shared/tags";

export type FinRow = {
  key: string; name: string; district: string | null; acct: string; alias: string[]; amt: number; refund: number; cat: number[]; mon: number[][];
  days: number; first: string | null; last: string | null; gap: number | null; iv: number | null; milkBox: number; gapWarn: number | null;
  fl: string[]; clues: [number, string][]; store: { code: string; name: string; auto: boolean } | null; match: string | null; note: string | null; inBrand: boolean;
  /** 已归类（对上门店库的门店，连锁账户也算）、能不能合并、合并进来的客户 */
  cls: boolean; mergeable: boolean; merged: { id: number; code: string; name: string }[];
};
const CC = FIN_CC.map((_, i) => `var(--fin-${i})`);
const p = defineProps<{ r: FinRow; on?: boolean; months: string[]; end?: string | null; selectable?: boolean; selected?: boolean }>();
const emit = defineEmits<{ pick: [key: string]; select: [key: string] }>();
const chips = computed(() => {
  const r = p.r, out: { t: string; cls?: string; title?: string }[] = [];
  if (r.fl.includes("warn")) out.push({ t: `保供预警 ${p.end ? `截至 ${+p.end.slice(5, 7)}/${+p.end.slice(8)} ` : ""}已断 ${r.gapWarn ?? r.gap} 天`, cls: "red" });
  if (r.fl.includes("drop")) out.push({ t: "用量下滑", cls: "org" });
  if (r.fl.includes("boost")) out.push({ t: "增强", cls: "blue" });
  if (r.fl.includes("chain")) out.push({ t: "连锁账户", cls: "blue" });
  for (const [d, x] of r.clues) out.push({ t: `${d < 0 ? "↓" : "↑"} ${x.split("：")[0]}`, cls: undefined, title: x });
  if (r.note) out.push({ t: `核实：${r.note}`, cls: "blue" });
  return out;
});
</script>

<style scoped>
.fin-card { min-width: 0; display: flex; flex-direction: column; gap: 6px; --fin-0: var(--blue); --fin-1: #6ca2c1; --fin-2: #adcbdd; --fin-3: #ddebf3; }
.fin-card:focus-visible { outline: 2px solid var(--blue-ln); outline-offset: 2px; }
.fin-card-heading { display: flex; align-items: baseline; gap: 8px; }
.fin-card-heading b { flex: 1; min-width: 0; overflow-wrap: anywhere; font-weight: 500; }
.cc-tags { margin: 0; }
.fin-pick { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; color: var(--ink-2); cursor: pointer; white-space: nowrap; }
.fin-pick input { accent-color: var(--ink); }
.fin-alias { font-size: 13px; overflow-wrap: anywhere; }
.fin-card-body { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; min-height: 60px; margin: 4px 0; }
.fin-total { text-align: right; font-size: 20px; line-height: 28px; font-weight: 600; }
.fin-total > span { display: block; font-size: 13px; line-height: 20px; color: var(--ink-2); font-weight: 400; }
.fin-cats { display: grid; grid-template-columns: 1fr auto 44px; gap: 2px 12px; font-size: 13px; }
.fin-cats > :nth-child(3n + 2), .fin-cats em { text-align: right; }
.fin-cats .k { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-2); }
.fin-cats .k::before { content: ''; width: 10px; height: 10px; border-radius: 2px; background: var(--c); }
.fin-cats em { font-style: normal; color: var(--ink-2); }
</style>
