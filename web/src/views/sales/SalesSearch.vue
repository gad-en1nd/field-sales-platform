<template>
  <div class="cc-side sales-search-page">
    <div class="ss-bar">
      <label class="cc-search ss-input">
        <span v-html="ic('search', 16)" />
        <input ref="box" v-model="q" placeholder="店名或地址" autocomplete="off" enterkeyhint="search" aria-label="搜门店">
        <button v-if="q" class="cc-ibtn" title="清除" @click="q = ''; box?.focus()" v-html="ic('x')" />
      </label>
      <button class="cc-btn txt" @click="back">取消</button>
    </div>
    <div v-if="!q.trim()" class="cc-sub">搜索范围：{{ cityName }}的门店（全国连锁只含已合作的）</div>
    <div v-else-if="failed" class="cc-sub" role="alert">搜索失败，请稍后重试 <button class="cc-btn" @click="retry++">重试</button></div>
    <div v-else class="cc-sub">{{ hits == null ? "正在搜…" : hits.length ? `${hits.length} 家匹配` : "没有匹配" }}</div>
    <div v-if="hits?.length" class="ph-rows">
      <button v-for="s in hits" :key="s.code" class="ph-row ss-hit" :class="{ dim: !s.mine }" @click="router.push(`/sales/store/${s.code}`)">
        <i v-if="itemOf(s.code)" class="ph-bul" :class="{ rd: itemOf(s.code)!.lane === '1', ok: !!itemOf(s.code)!.done }">{{ posOf(itemOf(s.code)!).n }}</i>
        <i v-else class="ph-bul ss-nobul" />
        <span class="t"><b>{{ s.name }}</b><span>{{ s.mine ? posTxt(s.code) : "别人的片区" }} · {{ dshort(s.district) || "—" }}{{ s.status !== "在营" ? ` · ${s.status}` : "" }}{{ s.address ? ` · ${s.address}` : "" }}</span></span>
        <span class="chev" v-html="ic('chevronRight', 16)" />
      </button>
    </div>
    <button v-if="hits || failed" class="cc-btn wide ss-report" @click="S.sheet = { kind: 'report', name: q.trim() }">
      <span v-html="ic('plusCircle')" />
      {{ failed ? "仍要上报新店" : hits && !hits.length ? "确认是新店，上报新店" : "搜不到？上报新店" }}
    </button>
  </div>
</template>

<script setup lang="ts">
// 手机整屏搜门店：结果底部就是“上报新店”，店名带过去
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { api } from "@/api/client";
import { city } from "@/session";
import { dshort, ic } from "@/ui";
import { itemOf, posOf, S } from "@/sales/state";
import { DAYN } from "@shared/visit";

type Hit = { code: string; name: string; address: string | null; district: string | null; status: string; bizType: string | null; mine: boolean };
const router = useRouter();
const box = ref<HTMLInputElement | null>(null);
const q = ref("");
const hits = ref<Hit[] | null>(null);
const cityName = computed(() => (S.home?.city.name ?? city.value?.name ?? "本城").replace(/市$/, ""));
const failed = ref(false), retry = ref(0);
watch([q, retry], ([v], _, onCleanup) => {
  failed.value = false;
  hits.value = null;
  if (!v.trim()) return;
  let current = true;
  const timer = window.setTimeout(async () => {
    try {
      const rows = await api.get<Hit[]>("/sales/search", { q: v.trim() });
      if (current) hits.value = rows;
    } catch { if (current) failed.value = true; }
  }, 250);
  onCleanup(() => { current = false; clearTimeout(timer); });
});
onMounted(() => box.value?.focus());
const posTxt = (code: string) => { const it = itemOf(code); if (!it) return "计划外"; const p = posOf(it); return `${p.d === S.home?.week.today ? "今天" : `周${DAYN[p.d]}`}第 ${p.n} 站`; };
const back = () => (window.history.state?.back ? router.back() : router.replace("/sales"));
</script>

<style scoped>
.sales-search-page { gap: 10px; }
.ss-bar { display: flex; align-items: center; gap: 8px; }
.ss-input { flex: 1; min-width: 0; width: auto; height: 40px; }
.ss-input { border-radius: 20px; }
.ss-hit.dim .t b { color: var(--ink-3); font-weight: 500; }
.ss-nobul { visibility: hidden; }
.ss-report { margin-top: 6px; }
</style>
