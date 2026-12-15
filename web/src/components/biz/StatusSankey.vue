<template>
  <div class="flowrow">
    <section class="cc-box flowbox" aria-label="客户状态流转">
      <h2>{{ title }}</h2>
      <div class="cc-sub">{{ cityName }}市有过订货的终端客户 {{ flow.customers.length }} 家</div>
      <div class="sels">
        <label>左侧月份<select v-model.number="m0" aria-label="左侧月份" @change="sel = null">
          <option v-for="(m, i) in flow.months" :key="m" :value="i" :disabled="i >= m1">{{ monthName(m) }}</option></select></label>
        <label>右侧月份<select v-model.number="m1" aria-label="右侧月份" @change="sel = null">
          <option v-for="(m, i) in flow.months" :key="m" :value="i" :disabled="i <= m0">{{ monthName(m) }}</option></select></label>
      </div>
      <div class="flow-plot-scroll"><div class="plot" :style="{ height: `${H}px` }">
        <svg :viewBox="`0 0 1000 ${H}`" preserveAspectRatio="none" aria-hidden="false">
          <path v-for="r in ribbons" :key="r.key" :d="r.d" :fill="r.c" :fill-opacity="r.op" role="button" tabindex="0" :aria-label="r.aria"
            @click="pick(r.sel)" @keydown.enter.prevent="pick(r.sel)" @keydown.space.prevent="pick(r.sel)" @mouseenter="hover = r.tip" @mouseleave="hover = null" />
        </svg>
        <div v-for="f in flowLabels" :key="f.key" class="flabel" :style="{ top: `${f.y}px` }">{{ f.v }}</div>
        <button v-for="n in nodes" :key="n.key" class="node" :aria-label="n.aria" :class="{ on: n.on }" :style="{ left: `${n.left}%`, top: `${n.y}px`, height: `${n.h}px`, background: n.c }" @click="pick(n.sel)" />
        <div v-for="l in labelsL" :key="l.key" class="lab l" :style="{ top: `${l.y}px` }"><b>{{ l.n }}</b> <span>{{ l.c }} 家</span></div>
        <div v-for="l in labelsR" :key="l.key" class="lab r" :style="{ top: `${l.y}px` }"><b>{{ l.n }}</b> <span>{{ l.c }} 家</span></div>
        <div v-if="tip" class="tip" :style="{ left: `${tip.x}%`, top: `${tip.y}px` }"><b>{{ tip.a }}</b><span>{{ tip.b }}</span><span v-if="tip.c">{{ tip.c }}</span></div>
      </div>
      </div>
      <div v-if="m0 < flow.streak - 1" class="cc-sub short">账本从 {{ monthName(flow.months[0]!) }}开始，{{ monthName(flow.months[m0]!) }}不足 {{ flow.streak }} 个月，没有连续订货。</div>
    </section>
    <aside v-if="panel" class="cc-box flowlist" aria-label="门店名单">
      <div class="lh"><div><h2>{{ panel.title }}</h2><div class="cc-sub">{{ panel.sub }}</div></div>
        <button class="cc-ibtn" aria-label="关闭名单" @click="sel = null">×</button></div>
      <div class="lc"><span>门店</span><span>{{ panel.head }}</span></div>
      <div class="ls"><button v-for="c in panel.rows" :key="c.code" class="row" @click="$emit('open', c)">
        <span class="nm"><b>{{ c.name }}</b><em>{{ [c.district, c.biz].filter(Boolean).join(" ") }}</em></span>
        <span class="v">{{ yuan(c.amounts[m0]!) }} → {{ yuan(c.amounts[m1]!) }}</span></button></div>
    </aside>
  </div>
</template>

<script setup lang="ts">
// 状态流转桑基图：两侧月份可调；点流向或色块在右侧列出门店，点门店进详情。月份和选中项放在地址栏，从详情返回时还原
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { yuan } from "@/ui";
import { type Flow, type FlowCustomer, monthName, STATES } from "./flow";

const props = defineProps<{ flow: Flow; cityName: string }>();
defineEmits<{ open: [c: FlowCustomer] }>();
type Sel = { t: "flow"; i: number; j: number } | { t: "L" | "R"; i: number };
const H = 470, GAP = 14, XL = 140, NW = 12, XR = 846;
const route = useRoute(), router = useRouter();
const n = props.flow.months.length;
const idx = (v: unknown, d: number) => { const i = props.flow.months.indexOf(String(v)); return i < 0 ? d : i; };
const m1 = ref(idx(route.query.to, n - 1)), m0 = ref(Math.min(idx(route.query.from, Math.max(0, Math.min(props.flow.streak - 1, n - 2))), m1.value - 1));
const parseSel = (v: unknown): Sel | null => {
  const p = String(v ?? "").split(":"), a = Number(p[1]), b = Number(p[2]);
  return p[0] === "flow" ? { t: "flow", i: a, j: b } : p[0] === "L" || p[0] === "R" ? { t: p[0], i: a } : null;
};
const sel = ref<Sel | null>(parseSel(route.query.sel));
const hover = ref<{ i: number; j: number; x: number; y: number } | null>(null);
const pick = (s: Sel) => { sel.value = s; hover.value = null; };
watch([m0, m1, sel], () => {
  const s = sel.value;
  void router.replace({ query: { ...route.query, from: props.flow.months[m0.value], to: props.flow.months[m1.value], sel: s ? (s.t === "flow" ? `flow:${s.i}:${s.j}` : `${s.t}:${s.i}`) : undefined } });
});

const stIdx = (k: string) => STATES.findIndex((s) => s.k === k);
const F = computed(() => {
  const t = STATES.map(() => STATES.map(() => [] as FlowCustomer[]));
  for (const c of props.flow.customers) t[stIdx(c.states[m0.value]!)]![stIdx(c.states[m1.value]!)]!.push(c);
  return t;
});
const L = computed(() => F.value.map((r) => r.reduce((a, x) => a + x.length, 0)));
const R = computed(() => STATES.map((_, j) => F.value.reduce((a, r) => a + r[j]!.length, 0)));
const layout = computed(() => {
  const total = props.flow.customers.length || 1, nL = L.value.filter(Boolean).length, nR = R.value.filter(Boolean).length;
  const sc = (H - GAP * (Math.max(nL, nR) - 1)) / total;
  const stack = (A: number[], k: number) => { let y = (H - (total * sc + GAP * (k - 1))) / 2; return A.map((c) => { const o = y; if (c) y += c * sc + GAP; return o; }); };
  const yL = stack(L.value, nL), yR = stack(R.value, nR), aL = [...yL], bR = [...yR];
  const a = STATES.map(() => STATES.map(() => 0)), b = STATES.map(() => STATES.map(() => 0));
  STATES.forEach((_, i) => STATES.forEach((__, j) => { a[i]![j] = aL[i]!; aL[i]! += F.value[i]![j]!.length * sc; }));
  STATES.forEach((_, j) => STATES.forEach((__, i) => { b[i]![j] = bR[j]!; bR[j]! += F.value[i]![j]!.length * sc; }));
  return { sc, yL, yR, a, b };
});
const active = (i: number, j: number) => { const s = sel.value; return !s || (s.t === "flow" ? s.i === i && s.j === j : s.t === "L" ? s.i === i : s.i === j); };
const ribbons = computed(() => {
  const { sc, a, b } = layout.value, out = [];
  for (let i = 0; i < STATES.length; i++) for (let j = 0; j < STATES.length; j++) {
    const v = F.value[i]![j]!.length; if (!v) continue;
    const h = v * sc, y0 = a[i]![j]!, y1 = b[i]![j]!, x1 = XL + NW, x2 = XR, m = (x1 + x2) / 2;
    const base = j === 3 ? 0.75 : j === 1 || j === 2 ? 0.55 : 0.42, isH = hover.value?.i === i && hover.value?.j === j;
    out.push({ key: `${i}-${j}`, v, d: `M${x1},${y0} C${m},${y0} ${m},${y1} ${x2},${y1} L${x2},${y1 + h} C${m},${y1 + h} ${m},${y0 + h} ${x1},${y0 + h} Z`, c: STATES[j]!.c,
      op: isH ? Math.min(base + 0.25, 1) : active(i, j) ? base : 0.12, aria: `${STATES[i]!.n} 到 ${STATES[j]!.n} ${v} 家`, sel: { t: "flow", i, j } as Sel, tip: { i, j, x: m / 10, y: (y0 + y1 + h) / 2 } });
  }
  return out.sort((p, q) => q.v - p.v);
});
const flowLabels = computed(() => {
  const { sc, a } = layout.value, out: { key: string; v: number; y: number }[] = [];
  F.value.forEach((r, i) => r.forEach((x, j) => { if (x.length * sc >= 16) out.push({ key: `${i}-${j}`, v: x.length, y: a[i]![j]! + (x.length * sc) / 2 }); }));
  return out;
});
const nodes = computed(() => {
  const { sc, yL, yR } = layout.value, out = [], s = sel.value;
  for (let i = 0; i < STATES.length; i++) {
    if (L.value[i]) out.push({ key: `L${i}`, left: XL / 10, y: yL[i]!, h: Math.max(L.value[i]! * sc - 1, 3), c: "var(--ink)", on: s?.t === "L" && s.i === i, aria: `${monthName(props.flow.months[m0.value]!)}${STATES[i]!.n} ${L.value[i]} 家`, sel: { t: "L", i } as Sel });
    if (R.value[i]) out.push({ key: `R${i}`, left: XR / 10, y: yR[i]!, h: Math.max(R.value[i]! * sc - 1, 3), c: STATES[i]!.c, on: s?.t === "R" && s.i === i, aria: `${monthName(props.flow.months[m1.value]!)}${STATES[i]!.n} ${R.value[i]} 家`, sel: { t: "R", i } as Sel });
  }
  return out;
});
/** 小节点的标签挤在一起时上下推开，保持原有顺序 */
function spread(ys: number[], gap: number) {
  const r = [...ys];
  for (let i = 1; i < r.length; i++) r[i] = Math.max(r[i]!, r[i - 1]! + gap);
  const over = (r.at(-1) ?? 0) - (H - 10);
  if (over > 0) { r[r.length - 1]! -= over; for (let i = r.length - 2; i >= 0; i--) r[i] = Math.min(r[i]!, r[i + 1]! - gap); }
  return r;
}
const labelsOf = (A: number[], Y: number[], tag: string) => {
  const { sc } = layout.value, xs = STATES.map((s, i) => ({ key: tag + i, n: s.n, c: A[i]!, y: Y[i]! + (A[i]! * sc) / 2 })).filter((x) => x.c);
  const ys = spread(xs.map((x) => x.y), 22);
  return xs.map((x, i) => ({ ...x, y: ys[i]! }));
};
const labelsL = computed(() => labelsOf(L.value, layout.value.yL, "L"));
const labelsR = computed(() => labelsOf(R.value, layout.value.yR, "R"));

const title = computed(() => {
  const a = monthName(props.flow.months[m0.value]!), b = monthName(props.flow.months[m1.value]!), t = L.value[0]!, k = F.value[0]![0]!.length, w = F.value[0]![2]!.length;
  return t ? `${a}连续订货的 ${t} 家，到 ${b}${k / t < 0.7 ? "只有" : "有"} ${k} 家仍连续订货${w ? `，${w} 家进入保供预警` : ""}` : `${a}到 ${b}的客户状态流转`;
});
const tip = computed(() => {
  const h = hover.value; if (!h) return null;
  const v = F.value[h.i]![h.j]!.length, tot = L.value[h.i]!;
  return { x: h.x, y: h.y, a: `${STATES[h.i]!.n} → ${STATES[h.j]!.n}`, b: `${v} 家`, c: tot ? `占 ${monthName(props.flow.months[m0.value]!)}${STATES[h.i]!.n} ${Math.round((v / tot) * 100)}%` : "" };
});
const panel = computed(() => {
  const s = sel.value; if (!s) return null;
  const a = monthName(props.flow.months[m0.value]!), b = monthName(props.flow.months[m1.value]!);
  let list: FlowCustomer[], t: string;
  if (s.t === "flow") { list = F.value[s.i]?.[s.j] ?? []; t = `${STATES[s.i]!.n} → ${STATES[s.j]!.n}`; }
  else if (s.t === "L") { list = F.value[s.i]?.flat() ?? []; t = `${a} ${STATES[s.i]!.n}`; }
  else { list = F.value.flatMap((r) => r[s.i] ?? []); t = `${b} ${STATES[s.i]!.n}`; }
  const tot = (m: number) => list.reduce((x, c) => x + c.amounts[m]!, 0);
  const key = (c: FlowCustomer) => Math.max(c.amounts[m0.value]!, c.amounts[m1.value]!);
  return { title: t, sub: `${list.length} 家，${a}合计 ${yuan(tot(m0.value))}，${b}合计 ${yuan(tot(m1.value))}`, head: `${a} → ${b}`, rows: [...list].sort((p, q) => key(q) - key(p)) };
});
</script>

<style scoped>
.flowrow { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 12px; }
.flowbox { flex: 999 1 560px; min-width: 0; padding: 20px; }
.flowbox h2, .flowlist h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }
.cc-sub { color: var(--ink-2); font-size: 13px; }
.short { margin-top: 8px; }
.sels { display: flex; justify-content: space-between; gap: 12px; margin-top: 12px; color: var(--ink-2); font-size: 13px; }
.sels label { display: flex; align-items: center; gap: 8px; }
.sels select { height: 32px; padding: 0 8px; border: 1px solid var(--ln-2); border-radius: 8px; background: var(--bg); color: var(--ink); font: inherit; cursor: pointer; }
.flow-plot-scroll { overflow-x: auto; padding-bottom: 4px; }
.plot { min-width: 800px; position: relative; margin-top: 12px; }
.plot svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.plot path { cursor: pointer; outline: none; }
.plot path:focus-visible { stroke: var(--ink); stroke-width: 1; vector-effect: non-scaling-stroke; }
.node { position: absolute; width: 1.2%; min-width: 8px; padding: 0; border: 0; border-radius: 2px; cursor: pointer; }
.node.on { box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--blue); }
.flabel { position: absolute; left: 15.6%; transform: translateY(-50%); font-size: 13px; font-weight: 600; pointer-events: none; }
.lab { position: absolute; transform: translateY(-50%); font-size: 13px; white-space: nowrap; pointer-events: none; }
.lab b { font-weight: 500; } .lab span { color: var(--ink-2); }
.lab.l { right: 87%; text-align: right; margin-right: 8px; } .lab.r { left: 86.6%; }
.tip { position: absolute; z-index: 5; transform: translate(-50%, -50%); display: flex; flex-direction: column; padding: 8px 10px; background: var(--bg); border-radius: 8px; box-shadow: var(--shadow-2); pointer-events: none; white-space: nowrap; font-size: 13px; }
.tip b { font-weight: 600; } .tip span:not(:last-child), .tip b + span { color: var(--ink-2); }
.flowlist { flex: 1 1 340px; min-width: 300px; max-width: 400px; padding: 14px 16px 6px; }
.lh { display: flex; justify-content: space-between; gap: 8px; }
.lc { display: flex; justify-content: space-between; margin-top: 10px; padding-bottom: 6px; color: var(--ink-2); font-size: 13px; font-weight: 500; }
.ls { max-height: 540px; overflow-y: auto; }
.row { display: flex; width: 100%; align-items: center; gap: 12px; min-height: 52px; padding: 6px 0; border: 0; border-top: .5px solid var(--ln); background: transparent; color: var(--ink); font: inherit; text-align: left; cursor: pointer; }
.row:hover b { color: var(--ink); }
.nm { flex: 1; min-width: 0; } .nm b { display: block; font-weight: 500; font-size: 14px; } .nm em { font-style: normal; display: block; font-size: 13px; color: var(--ink-2); }
.v { flex: none; font-size: 13px; white-space: nowrap; }
</style>
