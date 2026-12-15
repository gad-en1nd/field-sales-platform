<template>
  <div class="cc-page"><div class="cc-in">
  <header class="cc-hd"><h1 class="cc-h1"><span class="ib" v-html="ic('listChecks', 24)" />今日待办</h1><span class="cc-h1s">周{{ DAYN[(new Date().getDay() + 6) % 7] }} {{ md(new Date()) }}</span></header>
  <div v-if="err" class="cc-empty">{{ err }}</div>
  <div v-else-if="!ready" class="cc-empty">正在加载…</div>
  <div v-else class="todo-content">
    <div class="cc-stats">
      <button class="cc-stat stat-link" @click="go('checks')"><div class="k"><i class="cc-dot org" />待复核打卡</div><div class="v">{{ pending.length }}</div></button>
      <div class="cc-stat"><div class="k">待审新店</div><div class="v">{{ month!.reports.length }}</div></div>
      <div class="cc-stat"><div class="k">近期销售报关店</div><div class="v">{{ month!.closed.length }}</div></div>
      <div class="cc-stat"><div class="k"><i class="cc-dot red" />本周未跑保供预警</div><div class="v">{{ alerts.length }}</div></div>
    </div>

    <div class="todo-section">
      <div class="cc-sechd"><h2 class="cc-h2">待复核打卡<span class="n">{{ pending.length }}</span></h2><span class="sp" /><button class="cc-btn pri md" @click="go('checks')">逐条复核</button></div>
      <div class="table-wrap"><table class="cc-tb">
        <thead><tr><th>时间</th><th>销售</th><th>门店</th><th>复核原因</th><th class="r" /></tr></thead>
        <tbody>
          <tr v-for="c in pending.slice(0, 8)" :key="c.code">
            <td class="nw">{{ hm(c.serverTime) }}</td><td class="nw">{{ c.salesperson.name }}</td><td class="b">{{ c.store.name }}</td><td><span v-for="(flag, i) in c.flags" :key="i" class="cc-tag org">{{ flag }}</span></td>
            <td class="r nw"><button class="cc-btn sm" @click="router.push({ path: '/ops/checks', query: { code: c.code } })">去复核</button></td>
          </tr>
          <tr v-if="!pending.length"><td colspan="5" class="cc-empty">待复核的打卡都处理完了</td></tr>
        </tbody>
      </table></div>
    </div>

    <div class="todo-section">
      <div class="cc-sechd"><h2 class="cc-h2">待审新店<span class="n">{{ month!.reports.length }}</span></h2></div>
      <div class="table-wrap"><table class="cc-tb">
        <thead><tr><th>上报时间</th><th>销售</th><th>门店</th><th>区县</th><th class="r" /></tr></thead>
        <tbody>
          <tr v-for="r in month!.reports" :key="r.code">
            <td class="nw">{{ hm(r.at) }}</td><td class="nw">{{ r.salesperson }}</td><td class="b"><a @click="open(r.store.code)">{{ r.store.name }}</a><div v-if="r.note" class="s2">{{ r.note }}</div></td><td class="nw">{{ r.store.district ?? "区外" }}</td>
            <td class="r nw"><button class="cc-btn sm" :disabled="busy" @click="approve(r)">通过入库</button> <button class="cc-btn" :disabled="busy" @click="reject(r)">驳回</button></td>
          </tr>
          <tr v-if="!month!.reports.length"><td colspan="5" class="cc-empty">新店上报都审完了</td></tr>
        </tbody>
      </table></div>
    </div>

    <div class="todo-section">
      <div class="cc-sechd"><h2 class="cc-h2">销售报关店</h2><span class="cc-sub">近期</span></div>
      <div class="table-wrap"><table class="cc-tb">
        <thead><tr><th>上报日期</th><th>门店</th><th>区县</th><th class="r" /></tr></thead>
        <tbody>
          <tr v-for="c in month!.closed" :key="c.code">
            <td class="nw">{{ md(new Date(c.at)) }}</td><td class="b"><a @click="open(c.code)">{{ c.name }}</a></td><td class="nw">{{ c.district ?? "—" }}</td>
            <td class="r nw"><button class="cc-btn" :disabled="busy" @click="reopen(c)">撤销关店</button></td>
          </tr>
          <tr v-if="!month!.closed.length"><td colspan="4" class="cc-empty">近期没有销售报关店</td></tr>
        </tbody>
      </table></div>
    </div>

    <div class="todo-section">
      <div class="cc-sechd"><h2 class="cc-h2">本周未跑的保供预警<span class="n">{{ alerts.length }}</span></h2></div>
      <div class="table-wrap"><table class="cc-tb">
        <thead><tr><th>销售</th><th>安排</th><th>门店</th><th>原因</th></tr></thead>
        <tbody>
          <tr v-for="a in alerts" :key="a.id">
            <td class="nw">{{ a.sp }}</td><td class="nw">{{ a.weekday ? `周${DAYN[a.weekday - 1]}` : "—" }}</td><td class="b"><a @click="open(a.store)">{{ a.name }}</a><div class="s2">{{ a.district ?? "" }}</div></td><td class="wrap">{{ displayText(a.reason) }}</td>
          </tr>
          <tr v-if="!alerts.length"><td colspan="4" class="cc-empty">本周的保供预警都跑过了</td></tr>
        </tbody>
      </table></div>
    </div>

    <div v-if="month!.reportsDone.length" class="todo-section">
      <div class="cc-sechd"><h2 class="cc-h2">新店处理记录</h2><span class="cc-sub">最近 10 条</span></div>
      <div class="table-wrap"><table class="cc-tb">
        <thead><tr><th>处理时间</th><th>销售</th><th>门店</th><th>结果</th></tr></thead>
        <tbody>
          <tr v-for="r in month!.reportsDone" :key="r.code"><td class="nw">{{ hm(r.at) }}</td><td class="nw">{{ r.salesperson }}</td><td class="b">{{ r.name }}</td>
            <td><span class="cc-tag gry">{{ r.result === "通过" ? "已入库" : "已驳回" }}</span>{{ r.reason ? ` ${r.reason}` : "" }}</td></tr>
        </tbody>
      </table></div>
    </div>
    <div class="monthly-entry"><button class="cc-btn" @click="go('update')">月度待确认 {{ month!.pending.length }}</button></div>
  </div>
  </div></div>
</template>

<script setup lang="ts">
// 今日待办：运营默认页。待复核打卡、待审新店、销售报关店、本周未跑的保供预警集中在这里
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { api } from "@/api/client";
import { city, loadBadges } from "@/session";
import { ask, esc, hm, ic, md, showToast } from "@/ui";
import { DAYN } from "@shared/visit";

type Check = { code: string; serverTime: string; review: string; flags: string[]; salesperson: { name: string }; store: { name: string } };
type Report = { code: string; at: string; salesperson: string; note: string | null; store: { code: string; name: string; district: string | null } };
type Closed = { code: string; name: string; district: string | null; at: string };
type Done = { code: string; name: string; salesperson: string; result: string; at: string; reason: string | null };
type Month = { reports: Report[]; closed: Closed[]; pending: unknown[]; reportsDone: Done[] };
type Alert = { id: number; reason: string | null; weekday: number | null; store: string; name: string; district: string | null; sp: string };

const displayText = (s: string | null | undefined) => (s ?? "").replace(/\s*·\s*/g, " ");
const router = useRouter();
const err = ref(""), busy = ref(false), checks = ref<Check[] | null>(null), month = ref<Month | null>(null), alerts = ref<Alert[]>([]);
const ready = computed(() => !!checks.value && !!month.value);
const pending = computed(() => (checks.value ?? []).filter((c) => c.review === "待复核").sort((a, b) => a.serverTime.localeCompare(b.serverTime)));
const go = (p: string) => router.push(`/ops/${p}`);
const open = (c: string) => router.push(`/ops/store/${c}`);

async function load() {
  if (!city.value) return;
  const c = city.value.code;
  try {
    const [k, m, t] = await Promise.all([api.get<{ rows: Check[] }>("/ops/checkins", { city: c, days: 1 }), api.get<Month>("/ops/month-update", { city: c }), api.get<{ alerts: Alert[] }>("/ops/todo", { city: c })]);
    checks.value = k.rows; month.value = m; alerts.value = t.alerts; err.value = "";
  } catch (e) { err.value = (e as Error).message; }
}
onMounted(load);
watch(() => city.value?.code, load);

async function run(f: () => Promise<unknown>, msg: string) {
  busy.value = true;
  try { await f(); await load(); void loadBadges(); showToast(msg); } catch (e) { showToast(esc((e as Error).message)); } finally { busy.value = false; }
}
const approve = (r: Report) => run(() => api.post(`/ops/store-reports/${r.code}/approve`, {}), `「${esc(r.store.name)}」已入库`);
async function reject(r: Report) {
  const { choice, value } = await ask({ title: `驳回「${r.store.name}」`, body: "驳回原因会显示给上报的销售。", ok: "驳回", danger: true, input: { placeholder: "例如：同址已有门店", required: true } });
  if (choice === "ok") await run(() => api.post(`/ops/store-reports/${r.code}/reject`, { note: value }), `已驳回「${esc(r.store.name)}」`);
}
async function reopen(c: Closed) {
  const { choice } = await ask({ title: `撤销「${c.name}」的关店？`, body: "门店回到在营，可以重新排计划。", ok: "撤销关店" });
  if (choice === "ok") await run(() => api.post(`/ops/stores/${c.code}/reopen`, {}), `「${esc(c.name)}」已回到在营`);
}
</script>

<style scoped>
.cc-page { flex: 1; min-height: 0; overflow-y: auto; }
.todo-content { display: flex; flex-direction: column; gap: 40px; }
.stat-link { text-align: left; font: inherit; cursor: pointer; }
.stat-link:hover { background: var(--sel); }
.table-wrap { overflow-x: auto; }
.cc-tb { min-width: 640px; }
.cc-tb tbody tr:last-child td { border-bottom: 0; }
.cc-tb td.wrap { white-space: normal; min-width: 220px; }
.cc-tb a { cursor: pointer; color: var(--ink); }
.cc-tb a:hover { text-decoration: underline; }
.cc-tb .cc-tag + .cc-tag { margin-left: 4px; }
.monthly-entry { display: flex; justify-content: flex-end; }
@media (min-width: 1200px) { .cc-stats { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@media (max-width: 1199px) { .cc-page { padding: 32px 24px 48px; } }
</style>
