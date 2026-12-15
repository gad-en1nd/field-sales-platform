<template>
  <Teleport to="body"><div class="handover-overlay" @click.self="emit('close')">
    <div class="cc-box handover-dialog" role="dialog" aria-modal="true" aria-label="交接清单">
      <header class="cc-sechd"><h2 class="cc-h2">交接清单</h2><span class="sp" /><button class="cc-ibtn" aria-label="关闭交接清单" @click="emit('close')" v-html="ic('x')" /></header>
      <div v-if="err" class="cc-sub">{{ err }}</div>
      <div v-else-if="!h" class="cc-sub">正在加载…</div>
      <template v-else>
        <div class="cc-sub">{{ h.district.name }} {{ sn(h.from?.name) }} → {{ sn(h.to?.name) }} {{ h.status === "待生效" ? `${md(new Date(h.effectiveAt))} 起生效` : h.status === "已撤销" ? "已撤销" : `${hm(h.effectiveAt)} 已生效，转了 ${h.movedCards} 张卡` }}</div>
        <div class="cc-tip handover-intro">门店 {{ h.stores }} 家，已合作 {{ h.coop }} 家。拜访记录、门头照、门店档案、录音、冷却和约定日期都跟店走，接手人打开门店就能看到；已发生的打卡和统计留在原负责人名下。签约记给首单当天的负责人。</div>
        <template v-for="sec in sections" :key="sec.title">
          <template v-if="sec.items.length">
            <div class="handover-label">{{ sec.title }} {{ sec.items.length }}</div>
            <div class="cc-box handover-list">
              <template v-for="(o, i) in sec.items.slice(0, 8)" :key="i"><br v-if="i"><b>{{ o.name }}</b>：{{ displayText(o.why) }}</template>
              <template v-if="sec.items.length > 8"><br><span class="cc-sub">等 {{ sec.items.length }} 家</span></template>
            </div>
          </template>
        </template>
        <div class="handover-label">交接说明 {{ sn(h.from?.name) }}填，选填</div>
        <textarea class="cc-input" aria-label="交接说明" v-if="h.canEditNote" v-model="note" placeholder="比如：老板周三下午才在；这家在谈账期" @change="saveNote" />
        <div v-else class="cc-box handover-list"><template v-if="h.note">{{ h.note }}</template><span v-else class="cc-sub">还没写</span></div>
      </template>
      <div class="handover-footer"><button class="cc-btn pri" @click="emit('close')">关闭</button></div>
    </div>
  </div></Teleport>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api } from "@/api/client";
import { hm, ic, md, showToast } from "@/ui";
import { DAYN, LANE, RESULTS, type ResultKey } from "@shared/visit";

// 交接清单：运营在片区页、交出 / 接手的销售在自己那边都打开这一份
const props = defineProps<{ code: string }>();
const emit = defineEmits<{ close: [] }>();
type Ref = { code: string; name: string };
type H = {
  code: string; district: { code: string; name: string }; status: string; effectiveAt: string; movedCards: number;
  from: { name: string } | null; to: { name: string } | null; note: string | null; canEditNote: boolean; stores: number; coop: number;
  old: { store: Ref; lane: number; reason: string | null; customer: string }[];
  hot: { store: Ref; result: ResultKey; promisedDate: string | null; salesperson: string | null; at: string }[];
  undone: { store: Ref; lane: string; weekday: number | null }[];
  pendingChecks: { store: Ref; flags: string[] }[];
};
const h = ref<H | null>(null), err = ref(""), note = ref("");
const displayText = (s: string) => s.replace(/\s*·\s*/g, " ");
const sn = (n: string | null | undefined) => n ?? "（未分配）";

onMounted(async () => {
  try { h.value = await api.get<H>(`/handovers/${props.code}`); note.value = h.value.note ?? ""; }
  catch (e) { err.value = (e as Error).message; }
});

const sections = computed(() => {
  const x = h.value!;
  return [
    { title: "保供预警和增强的老客", items: x.old.map((o) => ({ name: o.store.name, why: `${o.lane === 1 ? "保供预警" : "增强"} ${o.reason ?? ""}` })) },
    { title: "有意向 / 约了下次", items: x.hot.map((c) => ({ name: c.store.name, why: `${RESULTS[c.result]}${c.promisedDate ? ` 约 ${c.promisedDate}` : ""} ${c.salesperson ?? ""} ${hm(c.at)}` })) },
    { title: "本周还没跑的卡（生效时转给接手人）", items: x.undone.map((u) => ({ name: u.store.name, why: `${LANE[u.lane]?.s ?? u.lane}${u.weekday ? ` 周${DAYN[u.weekday - 1]}` : ""}` })) },
    { title: "原负责人还在待复核的打卡（运营照常审）", items: x.pendingChecks.map((c) => ({ name: c.store.name, why: c.flags.join("、") })) },
  ];
});

async function saveNote() {
  try { await api.post(`/handovers/${props.code}/note`, { note: note.value }); showToast("已存交接说明"); }
  catch (e) { showToast((e as Error).message); }
}
</script>

<style scoped>
.handover-overlay { position: fixed; z-index: 1400; inset: 0; background: var(--ln-2); display: grid; place-items: center; padding: 20px 12px; }
.handover-dialog { box-sizing: border-box; width: min(560px, 100%); max-height: calc(100vh - 40px); max-height: calc(100dvh - 40px); overflow-y: auto; padding: 24px; box-shadow: var(--shadow-2); }
.handover-intro { margin-top: 16px; }
.handover-label { margin: 20px 0 8px; font-weight: 500; }
.handover-list { padding: 12px; line-height: 1.7; white-space: pre-wrap; }
.handover-dialog textarea { width: 100%; }
.handover-footer { display: flex; justify-content: flex-end; margin-top: 20px; }
@media (max-width: 767px) { .handover-dialog { padding: 20px; } }
</style>
