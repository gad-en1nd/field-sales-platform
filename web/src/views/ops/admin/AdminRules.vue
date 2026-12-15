<template>
  <div v-if="err" class="cc-empty" role="alert">{{ err }}</div>
  <div v-else-if="!d" class="cc-empty" role="status">正在加载…</div>
  <template v-else>
    <div v-if="!d.canEdit" class="cc-tip">只有总部管理员能改阈值与规则；这里只读。每人每周、每天的名额在“本周计划”页单独调，这里的“每天默认名额”只在没单独设时用。</div>
    <section v-for="g in GROUPS" :key="g.n" class="rules-section">
      <div class="cc-sechd"><h2 class="cc-h2">{{ g.n }}</h2></div>
      <div v-for="it in g.keys.map(item).filter((x) => !!x)" :key="it!.key" class="rules-row">
        <div class="rules-key">
          <div :id="`rule-${it!.key}`">{{ it!.note }}</div>
          <div class="rules-meta">
            <span class="cc-code">第 {{ it!.version }} 版</span>
            <span v-if="it!.history[0]?.by">{{ it!.history[0]!.by }}</span>
            <span v-if="it!.history[0]">{{ day(it!.history[0]!.at) }}</span>
            <span v-if="JSON.stringify(it!.value) !== JSON.stringify(it!.default)">默认 {{ show(it!.default) }}</span>
            <span v-if="LATER.has(it!.key)" class="cc-tag">{{ LATER.get(it!.key) }}</span>
            <button v-if="it!.history.length > 1" class="cc-btn txt rules-history-toggle" :aria-expanded="open.has(it!.key)" @click="tog(it!.key)">{{ open.has(it!.key) ? "收起历史" : `历史 ${it!.history.length} 版` }}</button>
          </div>
          <ol v-if="open.has(it!.key)" class="rules-history">
            <li v-for="h in it!.history" :key="h.version">第 {{ h.version }} 版 {{ show(h.value) }} {{ h.by ?? "初始" }} {{ day(h.at) }}<template v-if="h.note"> {{ h.note }}</template></li>
          </ol>
        </div>
        <div class="rules-values">
          <template v-if="Array.isArray(it!.value)">
            <label v-for="(_, i) in draft[it!.key] as number[]" :key="i" class="rules-cell">
              <span>{{ it!.key === "day_quota" ? DAYN[i] : `档 ${i + 1}` }}</span>
              <input v-model.number="(draft[it!.key] as number[])[i]" class="cc-input rules-number" type="number" min="0" :aria-label="`${it!.note} ${it!.key === 'day_quota' ? DAYN[i] : `档 ${i + 1}`}`" :disabled="!d.canEdit">
            </label>
          </template>
          <input v-else v-model.number="draft[it!.key]" class="cc-input rules-number" type="number" min="0" :step="FLOAT.has(it!.key) ? 0.05 : 1" :aria-labelledby="`rule-${it!.key}`" :disabled="!d.canEdit">
          <span class="rules-unit">{{ UNIT[it!.key] ?? "" }}</span>
        </div>
        <div v-if="d.canEdit && changed(it!.key)" class="rules-save">
          <input v-model.trim="why[it!.key]" class="cc-input" maxlength="200" aria-label="改动说明" placeholder="改动说明（选填）">
          <button class="cc-btn pri sm" :disabled="busy" @click="save(it!.key)">存为第 {{ it!.version + 1 }} 版</button>
          <button class="cc-btn txt sm" @click="reset(it!.key)">取消</button>
        </div>
      </div>
    </section>
  </template>
</template>

<script setup lang="ts">
// 阈值与规则：总部管理员改，按版本存
import { reactive, ref } from "vue";
import { api } from "@/api/client";
import { esc, showToast } from "@/ui";

type Hist = { version: number; value: unknown; note: string | null; at: string; by: string | null };
type Item = { key: string; note: string; default: unknown; value: unknown; version: number; history: Hist[] };
const d = ref<{ canEdit: boolean; items: Item[] } | null>(null), err = ref(""), busy = ref(false);
const draft = reactive<Record<string, unknown>>({}), why = reactive<Record<string, string>>({}), open = reactive(new Set<string>());
const DAYN = ["一", "二", "三", "四", "五", "六", "日"];
const FLOAT = new Set(["trip_km", "warn_gap_mult", "drop_ratio", "boost_ratio"]);
const GROUPS = [
  { n: "打卡与复核", keys: ["checkin_radius_m", "accuracy_max_m", "trip_km", "trip_kmh", "photo_gap_min", "late_upload_hours", "review_auto_days"] },
  { n: "计划", keys: ["day_quota", "cooldown_days"] },
  { n: "账本信号与标签", keys: ["stable_days", "warn_gap_mult", "warn_min_gap_days", "drop_ratio", "boost_ratio", "boost_min_days", "lapsed_days", "milk_box_tiers"] },
  { n: "登录与数据保留", keys: ["login_max_failures", "login_lock_minutes", "session_days", "media_retention_days", "contact_purge_years"] },
];
const UNIT: Record<string, string> = {
  checkin_radius_m: "米", accuracy_max_m: "米", trip_km: "公里", trip_kmh: "公里/小时", photo_gap_min: "分钟", late_upload_hours: "小时", review_auto_days: "天",
  day_quota: "家 / 人 / 天", cooldown_days: "天", stable_days: "天", warn_gap_mult: "倍", warn_min_gap_days: "天", drop_ratio: "（0–1）", boost_ratio: "（0–1）",
  boost_min_days: "天", lapsed_days: "天", milk_box_tiers: "箱", login_max_failures: "次", login_lock_minutes: "分钟", session_days: "天", media_retention_days: "天", contact_purge_years: "年",
};
// 这两项现在还没有读它的地方：到期清理在后续里程碑做
const LATER = new Map([["media_retention_days", "到期清理上线后生效"], ["contact_purge_years", "到期清理上线后生效"]]);
const item = (k: string) => d.value?.items.find((x) => x.key === k);
const show = (v: unknown) => Array.isArray(v) ? v.join(" / ") : String(v);
const day = (t: string) => new Date(t).toLocaleDateString("zh-CN");
const copy = (v: unknown) => (Array.isArray(v) ? [...v] : v);
const changed = (k: string) => JSON.stringify(draft[k]) !== JSON.stringify(item(k)?.value);
const reset = (k: string) => { draft[k] = copy(item(k)!.value); why[k] = ""; };
const tog = (k: string) => (open.has(k) ? open.delete(k) : open.add(k));
async function save(k: string) {
  busy.value = true;
  try {
    const r = await api.post<{ version: number }>(`/admin/settings/${k}`, { value: draft[k], note: why[k] || undefined });
    showToast(`已存为第 ${r.version} 版，新的计划和信号从现在起按新值算`);
    await load();
  } catch (e) { showToast(esc((e as Error).message)); } finally { busy.value = false; }
}
async function load() {
  try {
    d.value = await api.get("/admin/settings");
    for (const it of d.value!.items) { draft[it.key] = copy(it.value); why[it.key] = ""; }
  } catch (e) { err.value = (e as Error).message; }
}
void load();
</script>

<style scoped>
.rules-section { min-width: 0; }
.rules-section .cc-sechd { margin-bottom: 6px; }
.rules-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 24px; align-items: center; padding: 12px 0; border-top: 1px solid var(--ln); }
.rules-key { min-width: 0; }
.rules-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; font-size: 13px; color: var(--ink-2); }
.rules-history-toggle { height: auto; padding: 0; font-weight: 400; }
.rules-history { margin: 6px 0 0; padding-left: 18px; font-size: 13px; color: var(--ink-2); }
.rules-values { display: flex; align-items: flex-end; gap: 6px; }
.rules-cell { display: flex; flex-direction: column; align-items: center; gap: 2px; font-size: 13px; color: var(--ink-2); }
.rules-number { width: 64px; height: 32px; padding: 0 8px; text-align: right; appearance: textfield; }
.rules-number::-webkit-inner-spin-button, .rules-number::-webkit-outer-spin-button { margin: 0; appearance: none; }
.rules-unit { display: inline-flex; align-items: center; min-width: 64px; height: 32px; font-size: 13px; color: var(--ink-2); }
.rules-save { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.rules-save .cc-input { flex: 1; min-width: 160px; }
@media (max-width: 1199px) {
  .rules-row { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .rules-values { max-width: 100%; overflow-x: auto; justify-self: end; }
  .rules-cell, .rules-unit { flex: none; }
}
</style>
