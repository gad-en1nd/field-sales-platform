<template>
  <section class="audit-section">
    <div class="cc-sechd"><h2 class="cc-h2">操作日志<span v-if="rows" class="n">最近 {{ rows.length }} 条</span></h2>
      <AdminCitySelect v-model="selected" />
    </div>
    <div v-if="err" class="cc-empty" role="alert">{{ err }}</div>
    <div v-else-if="!rows" class="cc-empty" role="status">正在加载…</div>
    <div v-else class="audit-table"><table class="cc-tb">
        <thead><tr><th class="audit-time">时间</th><th class="audit-actor">操作人</th><th class="audit-object">对象</th><th class="audit-action">动作</th><th>内容</th></tr></thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id"><td class="nw cc-mut">{{ hm(r.at) }}</td><td class="nw">{{ r.actor }}</td><td class="nw">{{ TABLE[r.table] ?? r.table }}</td><td class="nw">{{ r.table === "store_phone" && r.action === "read" ? "查看门店电话" : ACTION[r.action] ?? r.action }}</td><td class="audit-detail">{{ detail(r) }}</td></tr>
          <tr v-if="!rows.length"><td colspan="5" class="cc-empty">还没有操作记录</td></tr>
        </tbody>
      </table></div>
  </section>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import AdminCitySelect from "@/components/AdminCitySelect.vue";
import { api } from "@/api/client";
import { city } from "@/session";
import { hm } from "@/ui";

type Row = { id: number; cityId: number | null; at: string; actor: string; table: string; rowId: string; action: string; note: string | null; before: unknown; after: unknown };
const TABLE: Record<string, string> = {
  store_phone: "门店电话", plan_item: "计划卡", quota: "名额", checkin: "打卡", store: "门店", store_report: "新店上报", change: "月度变更", month_update: "月度更新", app_user: "账号", user_role: "身份",
  salesperson: "销售档案", district_owner: "片区负责人", setting: "阈值与规则", brand_group: "品牌组", store_brand: "品牌组成员", handover: "交接", milk_brand: "现用牛奶选项",
};
const ACTION: Record<string, string> = { insert: "新增", update: "修改", delete: "删除", purge: "清除" };
const rows = ref<Row[] | null>(null), err = ref("");
const short = (v: unknown) => { const s = v == null ? "" : JSON.stringify(v); return s.length > 120 ? `${s.slice(0, 120)}…` : s; };
const detail = (r: Row) => r.note || short(r.after) || short(r.before);
const selected = ref(city.value?.code ?? "");
watch(() => city.value?.code, (c) => { selected.value = c ?? ""; });
watch(selected, async (c, _, onCleanup) => {
  rows.value = null; err.value = "";
  if (!c) return;
  let current = true;
  onCleanup(() => { current = false; });
  try {
    const data = await api.get<Row[]>("/admin/audit", { city: c });
    if (current) rows.value = data;
  } catch (e) { if (current) err.value = (e as Error).message; }
}, { immediate: true });
</script>

<style scoped>
.audit-section { min-width: 0; }
.audit-table { overflow-x: auto; }
.audit-time { width: 120px; }
.audit-actor, .audit-action { width: 104px; }
.audit-object { width: 128px; }
.audit-detail { min-width: 260px; overflow-wrap: anywhere; }
.cc-tb tbody tr:last-child td { border-bottom: 0; }
</style>
