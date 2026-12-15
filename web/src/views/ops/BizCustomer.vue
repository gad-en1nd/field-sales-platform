<template>
  <div class="cc-page customer-page"><div class="cc-in">
    <header><button class="cc-btn txt back" @click="back"><span v-html="ic('arrowLeft')" />返回经营画像</button><h1 class="cc-h1">{{ c?.name ?? "客户详情" }}</h1>
      <div v-if="c" class="cc-tags"><span class="cc-tag">未匹配门店</span><span v-if="c.district" class="cc-tag">{{ c.district }}</span><span class="cc-tag" :class="c.states.at(-1) === '断档' ? 'red' : c.states.at(-1) === '用量下滑' ? 'org' : ''">{{ stateName(c.states.at(-1)!) }}</span></div>
    </header>
  <div v-if="err" class="cc-empty">{{ err }}</div>
  <div v-else-if="!f" class="cc-empty">正在加载…</div>
  <div v-else-if="!c" class="cc-empty">没有找到这个客户</div>
  <div v-else class="customer-content">
    <div class="customer-orders">
      <div class="cc-kv"><div>月均用奶</div><div>{{ c.box != null ? `${c.box} 箱` : "—" }}</div>
        <div>月均采购额</div><div>{{ c.mAmt != null ? yuan(c.mAmt) : "—" }}</div>
        <div>非奶品类占比</div><div>{{ c.nonMilk != null ? `${c.nonMilk}%` : "—" }}</div>
        <div>最近订货</div><div>{{ c.last }}</div></div>
      <h2>每月订货</h2>
      <div class="customer-bars"><div v-for="b in bars" :key="b.m" class="mbar"><span class="val">{{ b.v }}</span><i :style="{ height: `${b.h}px`, background: b.c }" /><span>{{ b.m }}</span><span class="st">{{ b.st }}</span></div></div>
    </div>
  </div>
  </div></div>
</template>

<script setup lang="ts">
// 还没对上门店的客户：只有账本信息，版式跟门店详情的订货部分一致
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api } from "@/api/client";
import { type Flow, monthName, stateName } from "@/components/biz/flow";
import { city } from "@/session";
import { ic, yuan } from "@/ui";

const route = useRoute(), router = useRouter();
const f = ref<Flow | null>(null), err = ref("");
const c = computed(() => f.value?.customers.find((x) => x.code === route.params.code) ?? null);
const bars = computed(() => {
  const x = c.value; if (!x || !f.value) return [];
  const mx = Math.max(1, ...x.amounts), n = f.value.months.length;
  return f.value.months.map((m, i) => ({ m: monthName(m), v: x.amounts[i] ? yuan(x.amounts[i]!) : "—", h: Math.max(x.amounts[i] ? Math.round((x.amounts[i]! / mx) * 72) : 2, 2), c: i === n - 1 ? "var(--blue)" : "var(--ln-2)", st: stateName(x.states[i]!) }));
});
function back() { if (window.history.state?.back) router.back(); else void router.push("/ops/biz"); }
watch(() => city.value?.code, async (code) => {
  if (!code) return;
  try { f.value = await api.get<Flow>("/ops/data/biz/flow", { city: code }); } catch (e) { err.value = (e as Error).message; }
}, { immediate: true });
</script>

<style scoped>
.customer-page { overflow-y: auto; min-height: 0; padding: 32px; }
.customer-page > .cc-in { max-width: none; gap: 20px; }
.back { padding-left: 0; margin-bottom: 12px; }
.customer-content { width: 100%; max-width: 640px; }
.cc-kv { grid-template-columns: 98px minmax(0, 1fr); }
h2 { margin: 20px 0 8px; font-size: 16px; font-weight: 600; }
.customer-bars { display: flex; gap: 6px; overflow-x: auto; }
.mbar { flex: 1 0 48px; min-width: 0; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: 4px; height: 136px; font-size: 12px; color: var(--ink-2); }
.mbar i { display: block; width: 100%; max-width: 36px; border-radius: 3px; }
.mbar .val { color: var(--ink); white-space: nowrap; }
.mbar .st { font-size: 11px; white-space: nowrap; }
@media (max-width: 1199px) { .customer-page { padding: 24px; } }
</style>
