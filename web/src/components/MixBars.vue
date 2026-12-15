<template>
  <div class="mix-table-wrap"><table class="cc-tb mix-table">
    <thead><tr><th colspan="2">品类</th><th class="r">供货额</th><th class="r">占比</th><th class="r">毛利率</th></tr></thead>
    <tbody><tr v-for="m in rows.filter((x) => x.share >= 1)" :key="m.k">
      <td class="nw">{{ m.k.replace(/^咖啡(?=.{2})/, "") }}</td>
      <td class="mix-bar-cell"><div class="mix-bar" :style="{ width: `${m.share}%`, background: m.k === '奶制品' ? 'var(--blue)' : 'var(--t-blue-bg)' }" /></td>
      <td class="r nw">{{ yuan(m.amt) }}</td><td class="r">{{ m.share }}%</td><td class="r">{{ m.margin }}%</td>
    </tr></tbody>
  </table></div>
</template>

<script setup lang="ts">
import { yuan } from "@/ui";
// 品类横条：供货额占比 + 利润占比
export type Mix = { k: string; amt: number; share: number; gpShare: number; margin: number };
defineProps<{ rows: Mix[] }>();
</script>

<style scoped>
.mix-table-wrap { overflow-x: auto; }
.mix-table { min-width: 380px; font-size: 13px; }
.mix-table th, .mix-table td { padding-top: 6px; padding-bottom: 6px; }
.mix-table tbody tr:last-child td { border-bottom: 0; }
.mix-bar-cell { width: 100%; min-width: 80px; }
.mix-bar { height: 10px; min-width: 2px; border-radius: 2px; }

</style>
