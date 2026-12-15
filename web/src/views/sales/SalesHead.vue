<template>
  <header v-if="!phone || S.err || h?.handovers?.length || search" class="sales-head">
    <!-- 手机上头像、改密码、退出挪到“我的” -->
    <div v-if="!phone" class="sales-person">
      <span class="sales-avatar">{{ h?.me.avatarChar ?? h?.me.name.slice(-1) ?? "" }}</span>
      <div class="sales-person-info">
        <b>{{ h?.me.name ?? session.me?.user.name }}</b>
        <div class="cc-sub">{{ h?.areas.map((a) => dshort(a.name)).join("、") || "片区未分配" }}，{{ weekLabel() }}</div>
      </div>
    </div>
    <label v-if="search" class="cc-search">
      <span v-html="ic('search', 16)" />
      <input v-model="q" placeholder="搜索门店或地址" autocomplete="off" enterkeyhint="search">
      <button v-if="q" class="cc-ibtn" title="清除" @click="q = ''" v-html="ic('x')" />
    </label>
    <div v-if="S.err" class="cc-warn sales-notice">
      {{ S.err }}
      <button class="cc-btn" @click="loadHome">重试</button>
    </div>
    <div v-for="x in h?.handovers ?? []" :key="x.code" class="cc-tip sales-notice">
      <span v-html="ic('arrowLR')" />
      {{ handTxt(x) }}
      <button class="cc-btn" @click="S.sheet = { kind: 'hand', code: x.code }">交接清单</button>
    </div>
  </header>
  <section v-if="search && q.trim()" class="sales-results">
    <div class="cc-sub">搜索范围：{{ cityName }}的门店（全国连锁只含已合作的） {{ hits == null ? "正在搜…" : hits.length ? `${hits.length} 家匹配` : "没有匹配" }}</div>
    <button v-for="s in hits ?? []" :key="s.code" class="cc-card click sales-hit" @click="open(s.code)">
      <span v-html="ic('mapPin')" />
      <span class="sales-hit-info">
        <b>{{ s.name }}</b>
        <span class="cc-tags">
          <span class="cc-tag">{{ s.bizType === "coffee" ? "咖啡馆" : BIZ_LABEL[s.bizType ?? ""] ?? "门店" }}</span>
          <span class="cc-tag">{{ dshort(s.district) || "—" }}</span>
          <span v-if="s.status !== '在营'" class="cc-tag">{{ s.status }}</span>
        </span>
        <span class="cc-sub">{{ s.mine ? posTxt(s.code) : "别人的片区" }}</span>
      </span>
    </button>
    <button class="cc-btn wide" @click="S.sheet = { kind: 'report' }">
      <span v-html="ic('plusCircle')" />
      {{ hits && !hits.length ? "确认是新店，上报新店" : "搜不到？上报新店" }}
    </button>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { api } from "@/api/client";
import { city, session } from "@/session";
import { dshort, ic, md } from "@/ui";
import { weekLabel } from "@/week";
import { type Handover, itemOf, loadHome, posOf, S } from "@/sales/state";
import { BIZ_LABEL } from "@shared/tags";
import { DAYN } from "@shared/visit";

defineProps<{ search?: boolean; phone?: boolean }>();
const emit = defineEmits<{ searching: [on: boolean] }>();
const router = useRouter();
const h = computed(() => S.home);
const cityName = computed(() => (S.home?.city.name ?? city.value?.name ?? "本城").replace(/市$/, ""));
const q = ref("");
type Hit = { code: string; name: string; address: string | null; district: string | null; status: string; bizType: string | null; mine: boolean };
const hits = ref<Hit[] | null>(null);
let t = 0;
watch(q, (v) => {
  emit("searching", !!v.trim());
  clearTimeout(t); hits.value = null;
  if (!v.trim()) return;
  t = window.setTimeout(async () => {
    try { hits.value = await api.get<Hit[]>("/sales/search", { q: v.trim() }); } catch { hits.value = []; }
  }, 250);
});
const open = (code: string) => router.push(`/sales/store/${code}`);
const posTxt = (code: string) => { const it = itemOf(code); if (!it) return "计划外"; const p = posOf(it); return `周${DAYN[p.d]} 第 ${p.n} 站`; };

// 交接提示：待生效的本周照常跑；已生效的说转来几张卡
function handTxt(x: Handover) {
  const d = dshort(x.district), at = md(new Date(x.effectiveAt));
  if (x.status === "待生效") return x.out ? `${d} ${at} 起交给 ${x.to ?? "（未分配）"}，本周照常跑` : `${at} 起接手 ${d}（原 ${x.from ?? "未分配"}）`;
  return x.out ? `${d} 已交给 ${x.to ?? "（未分配）"}` : `本周接手 ${d}（原 ${x.from ?? "未分配"}），转来 ${x.movedCards} 张卡`;
}
</script>

<style scoped>
.sales-head { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.sales-person { display: flex; align-items: center; gap: 12px; }
.sales-avatar { flex: none; width: 40px; height: 40px; border-radius: 50%; background: var(--act); display: grid; place-items: center; font-size: 16px; font-weight: 600; }
.sales-person-info { min-width: 0; flex: 1; overflow-wrap: anywhere; }
.sales-person-info b { font-size: 20px; line-height: 28px; }
.sales-results { display: flex; flex-direction: column; gap: 8px; }
.sales-hit { display: flex; gap: 12px; align-items: flex-start; width: 100%; text-align: left; color: var(--ink); }
.sales-hit-info { min-width: 0; overflow-wrap: anywhere; }
.sales-hit-info > .cc-sub { display: block; margin-top: 6px; }
</style>
