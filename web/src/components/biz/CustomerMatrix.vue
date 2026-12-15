<template>
  <section class="cc-box mbox" aria-label="客户矩阵">
    <h2>{{ title }}</h2>
    <div class="cc-sub">按箱计终端客户 {{ pts.length }} 家；横轴月均用奶，纵轴非奶品类占采购额比例，气泡大小为月均采购额</div>
    <div class="lg"><span><i style="background:var(--blue)" />其他客户</span><span><i style="background:var(--t-red)" />保供预警</span></div>
    <div ref="plot" class="plot" :style="{ height: `${H}px` }">
      <template v-for="g in vx" :key="g.t"><div class="vl" :style="{ left: `${g.x}px` }" /><div class="xt" :style="{ left: `${g.x}px` }">{{ g.t }}</div></template>
      <template v-for="g in hy" :key="g.t"><div class="hl" :style="{ top: `${g.y}px` }" /><div class="yt" :style="{ top: `${g.y}px` }">{{ g.t }}</div></template>
      <div class="med" :style="{ left: `${medX}px` }" />
      <div class="band" :style="{ top: `${bandTop}px` }" />
      <button v-for="b in bubbles" :key="b.c.code" class="bub" :aria-label="b.aria" :class="{ red: b.red, on: hover === b.c.code }"
        :style="{ left: `${b.x}px`, top: `${b.y}px`, width: `${b.r * 2}px`, height: `${b.r * 2}px` }"
        @click="$emit('open', b.c)" @mouseenter="hover = b.c.code" @mouseleave="hover = null" @focus="hover = b.c.code" @blur="hover = null" />
      <div v-for="q in quads" :key="q.t" class="quad" :style="q.pos"><b>{{ q.t }}</b><span>{{ q.k }} 家</span></div>
      <div v-if="tip" class="tip" :style="{ left: `${tip.x}px`, top: `${tip.y}px`, transform: tip.tf }"><b>{{ tip.a }}</b><span>{{ tip.b }}</span><span class="v">{{ tip.c }}</span></div>
    </div>
  </section>
</template>

<script setup lang="ts">
// 客户矩阵气泡图：悬浮看门店名称、区域、上月订货总额，点开进详情。非奶品类占比低于 10% 的客户在虚线下方的一条带里，上下位置只为不重叠
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { yuan } from "@/ui";
import type { Flow, FlowCustomer } from "./flow";

const props = defineProps<{ flow: Flow }>();
defineEmits<{ open: [c: FlowCustomer] }>();
const H = 450, BAND = 76;
const bandTop = H - BAND;
const plot = ref<HTMLElement | null>(null), W = ref(900), hover = ref<string | null>(null);
let ro: ResizeObserver | null = null;
onMounted(() => { ro = new ResizeObserver(([e]) => { if (e) W.value = e.contentRect.width; }); if (plot.value) ro.observe(plot.value); });
onBeforeUnmount(() => ro?.disconnect());

const pts = computed(() => props.flow.customers.filter((c) => c.box != null));
const dom = computed(() => {
  const v = pts.value.map((c) => Math.log2(c.box!));
  return v.length ? [Math.floor(Math.min(...v)) - 0.15, Math.ceil(Math.max(...v)) + 0.15] as const : [0, 1] as const;
});
const X = (b: number) => ((Math.log2(b) - dom.value[0]) / (dom.value[1] - dom.value[0])) * W.value;
const LINE = 10; // 虚线：非奶品类占比高低的分界
const yMax = computed(() => Math.max(20, Math.ceil(Math.max(0, ...pts.value.map((c) => c.nonMilk ?? 0)) / 20) * 20));
const Y = (v: number) => bandTop - ((v - LINE) / (yMax.value - LINE)) * (bandTop - 12);
const med = computed(() => props.flow.medBox ?? 0);
const medX = computed(() => X(med.value || 1));
// 气泡面积按月均采购额，以九成分位为基准：个别特大客户封顶，不把其余客户压成一样小
const amtRef = computed(() => { const v = pts.value.map((c) => c.mAmt ?? 0).sort((a, b) => a - b); return Math.max(1, v[Math.floor((v.length - 1) * 0.9)] ?? 1); });
const radius = (a: number) => Math.max(6, Math.min(24, Math.sqrt(a / amtRef.value) * 16));
const lastIdx = computed(() => props.flow.months.length - 1);

const bubbles = computed(() => {
  const placed: { x: number; y: number; r: number }[] = [];
  const out = [...pts.value].sort((a, b) => (b.mAmt ?? 0) - (a.mAmt ?? 0)).map((c) => {
    const r = radius(c.mAmt ?? 0), x = X(c.box!);
    let y = Y(c.nonMilk ?? LINE);
    if (c.milkOnly) {
      // 从带子中线起上下找不重叠的位置；放不下就落在最靠中线处，小气泡画在上层仍能点到
      const mid = bandTop + BAND / 2, lim = BAND / 2 - 4;
      let best = mid;
      for (let k = 0; k <= 16; k++) {
        const d = ((k + 1) >> 1) * 5 * (k % 2 ? -1 : 1), t = mid + d;
        if (Math.abs(d) > lim) break;
        if (placed.every((p) => Math.hypot(p.x - x, p.y - t) >= p.r + r * 0.5)) { best = t; break; }
      }
      y = best; placed.push({ x, y, r });
    }
    const amt = c.amounts[lastIdx.value]!;
    return { c, x, y, r, red: c.states[lastIdx.value] === "断档", aria: `${c.name} ${c.district ?? ""} 上月订货总额 ${yuan(amt)}` };
  });
  return out;
});
const vx = computed(() => {
  const [a, b] = dom.value, out = [];
  for (let e = Math.ceil(a); e <= Math.floor(b); e++) out.push({ x: X(2 ** e), t: `${2 ** e} 箱` });
  return out;
});
const hy = computed(() => { const out = [{ y: bandTop + BAND / 2, t: "0%" }, { y: bandTop, t: `${LINE}%` }]; for (let v = 20; v <= yMax.value; v += 20) out.push({ y: Y(v), t: `${v}%` }); return out; });
const cnt = (f: (c: FlowCustomer) => boolean) => pts.value.filter(f).length;
const q4 = computed(() => cnt((c) => c.box! > med.value && c.milkOnly));
const quads = computed(() => [
  { t: "用奶少、非奶占比高", k: cnt((c) => c.box! <= med.value && !c.milkOnly), pos: { left: "8px", top: "4px" } },
  { t: "用奶多、非奶占比高", k: cnt((c) => c.box! > med.value && !c.milkOnly), pos: { right: "4px", top: "4px", textAlign: "right" as const } },
  { t: "用奶少、非奶占比低", k: cnt((c) => c.box! <= med.value && c.milkOnly), pos: { left: "8px", top: `${bandTop - 44}px` } },
  { t: "用奶多、非奶占比低", k: q4.value, pos: { right: "4px", top: `${bandTop - 44}px`, textAlign: "right" as const } },
]);
const title = computed(() => `${q4.value} 家用奶高于中位数、非奶品类占比低于 10%，是交叉销售最先要谈的客户`);
const tip = computed(() => {
  const b = bubbles.value.find((x) => x.c.code === hover.value); if (!b) return null;
  const above = b.y > 110, tx = b.x < 110 ? "0" : b.x > W.value - 110 ? "-100%" : "-50%";
  return { x: b.x, y: above ? b.y - b.r - 8 : b.y + b.r + 8, tf: `translate(${tx},${above ? "-100%" : "0"})`, a: b.c.name, b: b.c.district ?? "—", c: `上月订货总额 ${yuan(b.c.amounts[lastIdx.value]!)}` };
});
</script>

<style scoped>
.mbox { padding: 20px 20px 12px; }
h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }
.cc-sub { color: var(--ink-2); font-size: 13px; }
.lg { display: flex; gap: 16px; margin-top: 8px; color: var(--ink-2); font-size: 13px; }
.lg span { display: flex; align-items: center; gap: 6px; } .lg i { width: 10px; height: 10px; border-radius: 50%; }
.plot { position: relative; margin: 14px 8px 30px 44px; }
.vl { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--ln-rail); }
.hl { position: absolute; left: 0; right: 0; height: 1px; background: var(--ln); }
.xt { position: absolute; top: calc(100% + 6px); transform: translateX(-50%); font-size: 12px; color: var(--ink-2); white-space: nowrap; }
.yt { position: absolute; right: calc(100% + 8px); transform: translateY(-50%); font-size: 12px; color: var(--ink-2); }
.med { position: absolute; top: 0; bottom: 0; width: 0; border-left: 1px dashed var(--ink); }
.band { position: absolute; left: 0; right: 0; height: 0; border-top: 1px dashed var(--ink); }
.bub { position: absolute; transform: translate(-50%, -50%); padding: 0; border: 1.5px solid var(--bg); border-radius: 50%; background: rgba(51,126,169,0.78); cursor: pointer; }
.bub::after { content: ""; position: absolute; inset: -4px; border-radius: 50%; }
.bub.red { background: rgba(212,76,71,0.78); }
.bub.on, .bub:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--ink); z-index: 3; }
.quad { position: absolute; display: flex; flex-direction: column; font-size: 13px; pointer-events: none; text-shadow: 0 0 3px var(--bg), 0 0 3px var(--bg), 0 0 4px var(--bg); }
.quad b { font-weight: 600; } .quad span { color: var(--ink-2); }
.tip { position: absolute; z-index: 5; display: flex; flex-direction: column; padding: 8px 10px; background: var(--bg); border-radius: 8px; box-shadow: var(--shadow-2); pointer-events: none; white-space: nowrap; font-size: 13px; }
.tip b { font-weight: 600; } .tip span { color: var(--ink-2); } .tip .v { color: var(--ink); margin-top: 2px; }
</style>
