<template>
  <div class="month-bars">
    <div v-for="(m, i) in mon" :key="i" class="m">
      <div class="mc" :title="`${+months[i]!.slice(5)} 月 ${yuan(tot[i]!)}`"><template v-for="(v, k) in m" :key="k"><i v-if="v > 0" :style="{ height: `${(v / mx) * 100}%`, background: CC[k] }" /></template></div>{{ +months[i]!.slice(5) }}月
    </div>
  </div>
</template>

<script setup lang="ts">
// 逐月供货小柱，按品类堆叠，高度按本卡最高的月
import { computed } from "vue";
import { FIN_CC, yuan } from "@/ui";
const CC = FIN_CC.map((_, i) => `var(--fin-${i})`);
const p = defineProps<{ mon: number[][]; months: string[] }>();
const tot = computed(() => p.mon.map((m) => m.reduce((a, b) => a + b, 0)));
const mx = computed(() => Math.max(1, ...tot.value));
</script>

<style scoped>
.month-bars { display: flex; gap: 4px; align-items: flex-end; flex: none; --fin-0: var(--blue); --fin-1: #6ca2c1; --fin-2: #adcbdd; --fin-3: #ddebf3; }
.m { display: flex; flex-direction: column; align-items: center; gap: 2px; font-size: 11px; color: var(--ink-2); }
.mc { display: flex; flex-direction: column-reverse; justify-content: flex-start; width: 14px; height: 56px; }
.mc i { display: block; width: 100%; flex: none; }
</style>
