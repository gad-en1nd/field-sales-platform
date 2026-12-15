<template>
  <div class="lib-table-wrap"><table class="cc-tb">
    <thead><tr><th>门店</th><th>区县</th><th>标签</th><th class="act" /></tr></thead>
    <tbody>
      <tr v-for="s in list" :key="s.code" class="click" @click="emit('open', s.code)">
        <td><div class="nm"><i v-if="coop(s)" class="libdot" title="已合作" />{{ s.name }}</div><div class="s2 cc-clamp" :title="s.address">{{ shortAddr(s.address) }}</div></td>
        <td class="nw">{{ s.district ?? "—" }}</td>
        <td><div class="cc-tags"><template v-for="t in [tagsOf(s)]" :key="s.code">
          <span v-for="x in t.slice(0, 3)" :key="x.k" class="cc-tag" :class="x.cls">{{ x.label }}</span>
          <span v-if="t.length > 3" class="cc-more" :title="t.slice(3).map((x) => x.label).join('、')">+{{ t.length - 3 }}</span>
        </template></div></td>
        <td class="act nw" @click.stop><button class="cc-btn sm" @click="emit('plan', s)">加入计划</button></td>
      </tr>
      <tr v-if="!list.length"><td colspan="4" class="cc-empty">没有符合条件的门店</td></tr>
    </tbody>
  </table></div>
</template>

<script setup lang="ts">
// 门店标签库的门店表
import { LIB_TAGS } from "@shared/tags";
import { city } from "@/session";

export type LibStore = { code: string; name: string; address: string; district: string | null; lng: number; lat: number; tags: string[]; brand: number | null; tel?: string | null };
defineProps<{ list: LibStore[] }>();
const emit = defineEmits<{ open: [code: string]; plan: [s: LibStore] }>();
const LABEL = Object.fromEntries(LIB_TAGS.map((t) => [t.k, t.label]));
const coop = (s: LibStore) => s.tags.some((k) => k.startsWith("coop_") && k !== "coop_brand");
// 只有要人处理的（保供预警、用量下滑）上色并排前面，其余灰色描边；“已合作”由店名前的绿点表示，标签只留买什么；最多露 3 个
const ATTN: Record<string, string> = { warn: "red", drop: "org" };
const tagText = (k: string) => k === "biz_coffee" ? "咖啡馆" : coop({ tags: [k] } as LibStore) ? LABEL[k]!.replace(/^已合作·/, "") : LABEL[k]!.replaceAll("·", " ");
const tagsOf = (s: LibStore) => s.tags.filter((k) => LABEL[k])
  .sort((a, b) => +!ATTN[a] - +!ATTN[b])
  .map((k) => ({ k, cls: ATTN[k] ?? "", label: tagText(k) }));
// 地址去掉省、本市前缀（区县另有一列），限一行，悬停看全
const shortAddr = (a: string) => {
  const c = city.value?.name.replace(/市$/, "");
  let x = a.replace(/^[^\s市]{2,8}?(省|自治区)/, "");
  if (c && x.startsWith(c)) x = x.slice(c.length).replace(/^市/, "");
  return x || a;
};
</script>

<style scoped>
.lib-table-wrap { overflow-x: auto; }
.cc-tb { min-width: 650px; }
.nm { display: flex; align-items: center; gap: 4px; font-weight: 500; }
.libdot { width: 6px; height: 6px; border-radius: 50%; background: var(--t-grn); flex: none; }
.cc-tags { margin: 0; }
.act { text-align: right; }
</style>
