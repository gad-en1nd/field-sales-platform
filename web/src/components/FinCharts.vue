<template>
  <div class="fin-charts">
    <section class="cc-box fin-chart" aria-label="供货状态门店数">
      <h3>供货状态 · 门店数</h3>
      <div class="cc-sub">共 {{ cnt }} 家，{{ scope }}，按区县和搜索；点状态只做强调，比例不变</div>
      <div class="fin-pie">
        <svg viewBox="-6 -6 182 182" role="img" :aria-label="`供货状态门店数环形图，共 ${cnt} 家`">
          <circle v-if="!cnt" cx="85" cy="85" r="57" fill="none" stroke="var(--sel)" stroke-width="26" />
          <path v-for="sg in segs" :key="sg.k" :d="sg.d" :fill="sg.c" fill-rule="evenodd" stroke="#fff" stroke-width="2" :class="{ fade: dim(sg.k) }"
            role="button" tabindex="0" :aria-label="`${sg.n} ${sg.v} 家，占 ${pct(sg.v, cnt)}`" @click="emit('pick', sg.k)" @keydown.enter="emit('pick', sg.k)"><title>{{ sg.n }} {{ sg.v }} 家，占 {{ pct(sg.v, cnt) }}</title></path>
          <text x="85" y="84" text-anchor="middle" font-size="24" font-weight="600" fill="var(--ink)">{{ sel ? sel.v : cnt }}</text>
          <text x="85" y="102" text-anchor="middle" font-size="11" fill="var(--ink-2)">{{ sel ? `${sel.n} · 占 ${pct(sel.v, cnt)}` : "家门店" }}</text>
        </svg>
        <div class="fin-legend-grid">
          <template v-for="p in parts" :key="p.k">
            <i :style="{ background: p.c }" :class="{ fade: dim(p.k) }" />
            <button :class="{ dimmed: dim(p.k) }" :title="`只看${p.n}`" @click="emit('pick', p.k)">{{ p.n }}</button>
            <span class="num">{{ p.v }}</span><span class="pct">{{ pct(p.v, cnt) }}</span>
          </template>
        </div>
      </div>
    </section>
    <section class="cc-box fin-chart" aria-label="供货状态每月采购额">
      <h3>供货状态 · 每月采购额</h3>
      <div class="cc-sub">柱高是当月全部采购额，柱顶数字是{{ sel ? sel.n : "当月合计" }}，{{ scope }}</div>
      <svg :viewBox="`0 0 ${W} ${H}`" class="fin-bars" role="img" aria-label="每月采购额按供货状态堆叠">
        <line x1="0" :x2="W" :y1="H - BOT" :y2="H - BOT" stroke="var(--ln-2)" />
        <g v-for="col in cols" :key="col.m">
          <rect v-for="r in col.rects" :key="r.k" :x="col.x" :y="r.y" :width="CW" :height="r.h" rx="2" :fill="r.c" :class="{ fade: dim(r.k) }" @click="emit('pick', r.k)"><title>{{ col.label }} {{ r.n }} {{ yuan(r.v) }}</title></rect>
          <text :x="col.x + CW / 2" :y="col.top - 6" text-anchor="middle" font-size="11" fill="var(--ink-2)">{{ wan(col.lab) }}</text>
          <text :x="col.x + CW / 2" :y="H - 6" text-anchor="middle" font-size="12" fill="var(--ink-2)">{{ col.label }}</text>
        </g>
      </svg>
      <div class="fin-chips">
        <button v-for="p in parts" :key="p.k" :class="{ fade: dim(p.k) }" @click="emit('pick', p.k)"><i :style="{ background: p.c }" />{{ p.n }}</button>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
// 客户采购的两张图：供货状态门店数（环形）、每月采购额（按月堆叠）。只跟区县、搜索、页签走；
// 选中某个状态时这一类保持原样、其余淡出，比例的分母不变。
import { computed } from "vue";
import type { FinRow } from "@/components/FinCard.vue";
import { yuan } from "@/ui";
import { FIN_ST, stOf } from "@/components/finStatus";

const p = defineProps<{ rows: FinRow[]; months: string[]; ff: string; scope: string }>();
const emit = defineEmits<{ pick: [k: string] }>();
const W = 360, H = 170, TOP = 22, BOT = 22, CW = 38;
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");
const wan = (n: number) => (n >= 10000 ? `${(n / 10000).toFixed(1).replace(/\.0$/, "")} 万` : yuan(n));
const dim = (k: string) => !!p.ff && FIN_ST.some((s) => s.k === p.ff) && p.ff !== k;
const tot = (m: number[]) => m.reduce((a, b) => a + b, 0);
const parts = computed(() => FIN_ST.map((s) => ({ ...s, v: p.rows.filter((r) => stOf(r) === s.k).length })));
const cnt = computed(() => p.rows.length);
const sel = computed(() => parts.value.find((x) => x.k === p.ff));
const segs = computed(() => {
  const R = 70, r = 44, C = 85, n = cnt.value, out: { k: string; n: string; c: string; v: number; d: string }[] = [];
  if (!n) return out;
  let a0 = -Math.PI / 2;
  const pt = (rad: number, a: number) => `${(C + rad * Math.cos(a)).toFixed(2)} ${(C + rad * Math.sin(a)).toFixed(2)}`;
  for (const x of parts.value) {
    if (!x.v) continue;
    const a1 = a0 + (x.v / n) * Math.PI * 2, big = a1 - a0 > Math.PI ? 1 : 0, Ro = p.ff === x.k ? R + 4 : R;
    const d = x.v === n
      ? `M ${pt(Ro, 0)} A ${Ro} ${Ro} 0 1 1 ${pt(Ro, Math.PI)} A ${Ro} ${Ro} 0 1 1 ${pt(Ro, 0)} M ${pt(r, 0)} A ${r} ${r} 0 1 0 ${pt(r, Math.PI)} A ${r} ${r} 0 1 0 ${pt(r, 0)} Z`
      : `M ${pt(Ro, a0)} A ${Ro} ${Ro} 0 ${big} 1 ${pt(Ro, a1)} L ${pt(r, a1)} A ${r} ${r} 0 ${big} 0 ${pt(r, a0)} Z`;
    out.push({ ...x, d });
    a0 = a1;
  }
  return out;
});
const cols = computed(() => {
  const ms = p.months, gap = (W - CW * ms.length) / Math.max(1, ms.length);
  const mt = ms.map((_, i) => FIN_ST.map((s) => ({ ...s, v: p.rows.filter((r) => stOf(r) === s.k).reduce((a, r) => a + tot(r.mon[i] ?? []), 0) })));
  const mx = Math.max(1, ...mt.map((m) => m.reduce((a, x) => a + x.v, 0)));
  return mt.map((m, i) => {
    const x = gap / 2 + i * (CW + gap);
    let y = H - BOT;
    const rects: { k: string; n: string; c: string; v: number; y: number; h: number }[] = [];
    for (const s of m) {
      if (!s.v) continue;
      const h = (s.v / mx) * (H - TOP - BOT);
      y -= h;
      rects.push({ ...s, y, h: Math.max(0, h - 2) });
    }
    const lab = sel.value ? m.find((s) => s.k === sel.value!.k)!.v : m.reduce((a, s) => a + s.v, 0);
    return { m: ms[i]!, label: `${Number(ms[i]!.slice(5))} 月`, x, top: y, rects, lab };
  });
});
</script>

<style scoped>
.fin-charts { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 12px; }
.fin-chart { padding: 16px 18px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.fin-chart h3 { margin: 0; font-size: 15px; font-weight: 600; }
.fin-chart > .cc-sub { margin-top: -8px; font-size: 13px; }
.fin-pie { display: flex; gap: 20px; align-items: center; flex-wrap: wrap; }
.fin-pie svg { width: 170px; height: 170px; flex: none; max-width: 100%; }
.fin-pie path { cursor: pointer; }
.fin-legend-grid { display: grid; grid-template-columns: auto 1fr auto auto; gap: 6px 10px; align-items: center; font-size: 13px; flex: 1; min-width: 200px; }
.fin-legend-grid i { width: 10px; height: 10px; border-radius: 2px; }
.fin-legend-grid button { all: unset; cursor: pointer; }
.fin-legend-grid button:focus-visible { outline: 2px solid var(--blue-ln); }
.fin-legend-grid .dimmed { color: var(--ink-3); }
.fin-legend-grid .num { text-align: right; font-variant-numeric: tabular-nums; }
.fin-legend-grid .pct { text-align: right; color: var(--ink-2); min-width: 40px; font-variant-numeric: tabular-nums; }
.fin-bars { width: 100%; height: auto; max-height: 220px; }
.fin-bars rect { cursor: pointer; }
.fin-chips { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: var(--ink-2); }
.fin-chips button { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.fin-chips i { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
.fade { opacity: .22; }
@media (max-width: 1100px) { .fin-charts { grid-template-columns: minmax(0, 1fr); } }
</style>
