<template>
  <!-- 手机：本周成绩是大数字加进度格，不套黑块；按天分组，细线行只写时间、店名、结果，只有待复核和驳回才写状态 -->
  <div v-if="phone" class="cc-side sales-records sr-ph">
    <div class="sr-hd">
      <b>我的记录</b><span class="cc-sub">{{ data ? `${mdOf(data.week.dates[0]!)} – ${mdOf(data.week.dates[6]!)}` : "" }}</span>
      <span class="sales-spacer" />
      <button v-if="week" class="cc-btn" @click="week = ''">本周</button>
      <button class="cc-btn" :disabled="!data" @click="week = data!.week.prev">上一周</button>
    </div>
    <SalesHead :phone="true" />
    <div v-for="j in pendingChecks" :key="j.id" class="sales-pending">
      <span>还没传上去：{{ j.label }}{{ j.dead ? `（${j.dead}）` : "" }}</span>
      <span class="cc-sub">{{ hm(j.at) }}</span>
    </div>
    <div v-if="err" class="cc-empty">{{ err }}</div>
    <div v-else-if="!data" class="cc-empty">正在加载…</div>
    <template v-else>
      <div class="ph-stat"><b>{{ tot.done }}</b><small>/ {{ tot.plan }} 站</small><span class="sp" /><span class="sub">打卡 {{ tot.visits }}{{ tot.pending ? ` · 待复核 ${tot.pending}` : "" }}{{ tot.rejected ? ` · 驳回 ${tot.rejected}` : "" }}</span></div>
      <div v-if="tot.plan" class="ph-ticks"><i v-for="k in tot.plan" :key="k" :class="{ f: k <= tot.done }" /></div>
      <template v-for="day in data.days" :key="day.date">
        <div class="ph-lh sr-lh"><span>{{ day.today ? "今天" : `周${DAYN[day.d]}` }} {{ mdOf(day.date) }}</span><span>{{ day.log.visits ? `${day.log.visits} 家` : "" }}</span></div>
        <div v-if="day.today" class="sales-note-row">
          <input class="cc-input" v-model="noteDraft" maxlength="200" placeholder="今天的备注（选填）">
          <button class="cc-btn" :disabled="noteBusy || noteDraft === (day.note ?? '')" @click="saveNote">保存</button>
        </div>
        <div v-else-if="day.note" class="cc-sub">备注：{{ day.note }}</div>
        <div class="ph-rows">
          <div v-for="c in checksOn(day.date)" :key="c.code" class="sr-rec">
            <div class="ph-row">
              <time>{{ hhmm(c.time) }}</time>
              <button class="t sr-t" @click="router.push(`/sales/store/${c.store.code}`)"><b>{{ c.store.name }}</b><span>{{ c.result ? (RESULTS[c.result as ResultKey] ?? c.result).replaceAll(' · ', '，') : "—" }}{{ c.note ? `：${c.note}` : "" }}</span></button>
              <span v-if="c.review === '待复核' || c.review === '驳回' || !c.inPlan" class="sr-st" :class="{ bad: c.review === '驳回' }">{{ c.review === "驳回" ? "驳回" : c.review === "待复核" ? "待复核" : "计划外" }}</span>
            </div>
            <div v-if="c.rejectReason" class="sr-why bad">{{ c.rejectReason }}。这次不算拜访</div>
            <div v-else-if="c.flags.length && c.review === '待复核'" class="sr-why">{{ c.flags.join("、") }}</div>
            <details v-if="c.photos.length || c.recordings.length || c.canEdit" class="sr-more">
              <summary>{{ [c.photos.length ? `照片 ${c.photos.length}` : "", c.recordings.length ? `录音 ${c.recordings.length}` : "", c.canEdit ? "可修改" : ""].filter(Boolean).join(" · ") }}</summary>
              <div class="sales-record-photos"><template v-for="p in c.photos" :key="p.id"><MediaPreview kind="photo" :id="p.id" :expired="p.expired" class="sales-photo-thumb" /></template></div>
              <template v-for="(r, i) in c.recordings" :key="r.clientId">
                <div class="cc-sub" style="margin-top:6px">录音第 {{ i + 1 }} 段 {{ hhmm(r.startedAt) }} {{ mmss(r.durationS ?? 0) }} {{ r.expired ? "" : r.status }}{{ r.interrupted ? " 中断" : "" }}</div>
                <MediaPreview v-if="r.expired || r.status === '已上传'" kind="recording" :id="r.clientId" :expired="r.expired" />
              </template>
              <button v-if="c.canEdit" class="cc-btn" style="margin-top:8px" @click="edit(c)">改结果、备注、清单</button>
            </details>
          </div>
        </div>
      </template>
      <div v-if="!data.days.length" class="cc-empty">这一周还没开始</div>
      <div class="ss-folds sr-folds">
        <details>
          <summary>{{ data.week.frozen ? "周报 已定稿" : "本周周报 · 周日 24 点定稿" }}<span v-html="ic('chevronDown', 16)" /></summary>
          <WeekReport :w="data.report" :title="data.week.frozen ? '周日 24 点结算后定稿' : '进行中的预览，周日 24 点结算后定稿'" />
        </details>
        <details v-if="reports.length">
          <summary>我上报的新店<span class="cc-sub">{{ reports.length }} 家</span><span v-html="ic('chevronDown', 16)" /></summary>
          <div v-for="r in reports" :key="r.code" class="sr-rep">
            <div class="sales-record-heading"><b>{{ r.name }}</b><span :class="{ 'sr-bad': r.result === '驳回' }">{{ r.result === "通过" ? "已入库" : r.result === "驳回" ? "已驳回" : "待审核" }}</span></div>
            <div class="cc-sub">{{ dshort(r.district) }} {{ hm(r.reportedAt) }} 上报</div>
            <div v-if="r.reason" class="sr-why bad">驳回原因：{{ r.reason }}</div>
          </div>
        </details>
      </div>
    </template>
  </div>
  <div v-else class="cc-side sales-records">
    <h1 class="cc-h1">
      <span class="ib" v-html="ic('list', 24)" />
      我的记录
    </h1>
    <div class="sales-week-nav">
      <b>{{ data ? `${mdOf(data.week.dates[0]!)} – ${mdOf(data.week.dates[6]!)}` : "" }}</b>
      <span class="cc-sub">{{ data?.week.current ? "本周" : data ? "往周" : "" }}</span>
      <span class="sales-spacer" />
      <button class="cc-btn" :disabled="!data" @click="week = data!.week.prev">上一周</button>
      <button v-if="week" class="cc-btn" @click="week = ''">回到本周</button>
    </div>
    <div v-if="pendingChecks.length" class="sales-pending-heading">
      <span>
        <b>还没传上去</b>
        存在手机里，联网后自动传
      </span>
    </div>
    <div v-for="j in pendingChecks" :key="j.id" class="sales-pending">
      <span>{{ j.label }}{{ j.dead ? `：传不上去（${j.dead}）` : "" }}</span>
      <span class="cc-sub">{{ hm(j.at) }}</span>
    </div>
    <div v-if="err" class="cc-empty">{{ err }}</div>
    <div v-else-if="!data" class="cc-empty">正在加载…</div>
    <template v-else>
      <details v-if="reports.length" class="sales-details">
        <summary>
          我上报的新店
          {{ reports.length }}
          家
          <span>▾</span>
        </summary>
        <div v-for="r in reports" :key="r.code" class="cc-card sales-record">
          <div class="sales-record-heading">
            <b>{{ r.name }}</b>
            <span class="sales-review" :class="r.result === '通过' ? '' : 'org'">{{ r.result === "通过" ? "已入库" : r.result === "驳回" ? "已驳回" : "待审核" }}</span>
          </div>
          <div class="cc-sub">{{ dshort(r.district) }} {{ hm(r.reportedAt) }} 上报</div>
          <div v-if="r.reason" class="sales-rejection">驳回原因：{{ r.reason }}</div>
        </div>
      </details>
      <details class="sales-details">
        <summary>
          {{ data.week.frozen ? "周报 已定稿" : "本周周报 进行中" }}
          <span>▾</span>
        </summary>
        <WeekReport :w="data.report" :title="data.week.frozen ? '周日 24 点结算后定稿' : '进行中的预览，周日 24 点结算后定稿'" />
      </details>
      <template v-for="day in data.days" :key="day.date">
        <div class="sales-day-log">
          <div class="sales-record-heading">
            <span>周{{ DAYN[day.d] }} {{ mdOf(day.date) }}{{ day.today ? " 今天" : "" }}</span>
            <span>{{ day.log.visits }} 家打卡</span>
          </div>
          <div class="sales-day-summary">计划 {{ day.log.doneBy }}/{{ day.log.plan }} 完成{{ day.log.outPlan ? ` 计划外 ${day.log.outPlan}` : "" }}{{ day.log.pending ? ` 待复核 ${day.log.pending}` : "" }}{{ day.log.rejected ? ` 驳回 ${day.log.rejected}` : "" }}</div>
          <div v-if="day.log.visits" class="sales-day-summary">{{ resultsTxt(day.log.results) }} 清单 {{ pct(day.log.full) }}{{ day.log.recN ? ` 录音 ${day.log.recN} 段 ${mmss(day.log.recSeconds)}` : "" }}{{ day.log.km ? ` 直线里程 ${km(day.log.km)}` : "" }}</div>
          <div v-if="day.today" class="sales-note-row">
            <input class="cc-input" v-model="noteDraft" maxlength="200" placeholder="今天的备注（选填），比如：下午下雨，少跑两家">
            <button class="cc-btn" :disabled="noteBusy || noteDraft === (day.note ?? '')" @click="saveNote">保存</button>
          </div>
          <div v-else-if="day.note" class="sales-day-summary">备注：{{ day.note }}</div>
        </div>
        <div v-for="c in checksOn(day.date)" :key="c.code" class="cc-card sales-record">
          <div class="sales-record-heading">
            <b>
              <a style="cursor:pointer" @click="router.push(`/sales/store/${c.store.code}`)">{{ c.store.name }}</a>
            </b>
            <span>
              <span v-if="!c.inPlan" class="cc-tag">计划外</span>
              <span class="sales-review" :class="stCls(c.review)">{{ stTxt(c.review) }}</span>
            </span>
          </div>
          <div class="cc-sub">{{ hhmm(c.time) }} {{ dshort(c.store.district) }}{{ c.distanceM != null ? ` 距门店 ${km(c.distanceM)}` : " 无定位" }}{{ c.accuracyM != null ? ` ±${c.accuracyM} m` : "" }}{{ late(c) ? ` ${hm(c.serverTime)} 才传上` : "" }}</div>
          <div class="sales-record-result">{{ c.result ? (RESULTS[c.result as ResultKey] ?? c.result).replaceAll(' · ', '，') : "—" }}{{ c.gapReason ? ` 保供预警原因：${c.gapReason}` : "" }}{{ c.promisedDate ? ` 约 ${c.promisedDate}` : "" }}{{ c.note ? `：${c.note}` : "" }}</div>
          <div v-if="c.mergedInto" class="cc-sub">同店同日合并：以当天最后一次为准</div>
          <div v-if="c.flags.length && c.review !== '驳回'" class="cc-sub">复核原因：{{ c.flags.join("、") }}</div>
          <div v-if="c.rejectReason" class="sales-rejection">已驳回：{{ c.rejectReason }}。这次不算拜访，冷却已撤销</div>
          <div class="sales-record-photos">
            <template v-for="p in c.photos" :key="p.id">
              <MediaPreview kind="photo" :id="p.id" :expired="p.expired" class="sales-photo-thumb" />
            </template>
          </div>
          <template v-for="(r, i) in c.recordings" :key="r.clientId">
            <div class="cc-sub" style="margin-top:6px">录音第 {{ i + 1 }} 段 {{ hhmm(r.startedAt) }} {{ mmss(r.durationS ?? 0) }} {{ r.expired ? "" : r.status }}{{ r.interrupted ? " 中断" : "" }}</div>
            <MediaPreview v-if="r.expired || r.status === '已上传'" kind="recording" :id="r.clientId" :expired="r.expired" />
          </template>
          <div v-if="c.canEdit" class="sales-record-edit">
            <button class="cc-btn" @click="edit(c)">改结果、备注、清单</button>
          </div>
        </div>
      </template>
      <div v-if="!data.days.length" class="cc-empty">这一周还没开始</div>
    </template>
  </div>

</template>

<script setup lang="ts">
// 我的记录：顶部本周周报；按天倒序，每天一行日记录（今天可写备注），下面是当天的打卡（照片、录音、复核状态、驳回原因）
import MediaPreview from "@/components/MediaPreview.vue";
import { phoneGet, usePhone } from "@/phone";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { api } from "@/api/client";
import WeekReport, { type WeekStat } from "@/components/WeekReport.vue";
import { useMap } from "@/map";
import { dshort, hm, ic, km, mmss, pct, showToast } from "@/ui";
import { sync } from "@/sales/outbox";
import { S } from "@/sales/state";
import { DAYN, RESULTS, type ResultKey } from "@shared/visit";
import SalesHead from "./SalesHead.vue";

type DayLog = { plan: number; doneBy: number; visits: number; outPlan: number; pending: number; rejected: number; results: [string, number][]; full: number | null; recN: number; recSeconds: number; km: number };
type Check = {
  code: string; date: string; time: string; serverTime: string; store: { code: string; name: string; district: string | null }; inPlan: boolean; review: string; flags: string[];
  rejectReason: string | null; mergedInto: string | null; distanceM: number | null; accuracyM: number | null; result: string | null; gapReason: string | null; promisedDate: string | null;
  note: string | null; answers: Record<string, unknown>; canEdit: boolean;
  photos: { id: number; takenAt: string | null; source: string | null; expired: boolean }[];
  recordings: { clientId: string; startedAt: string; durationS: number | null; status: string; interrupted: boolean; expired: boolean }[];
};
type Data = { week: { monday: string; dates: string[]; today: number; current: boolean; frozen: boolean; prev: string }; report: WeekStat; days: { d: number; date: string; note: string | null; today: boolean; log: DayLog }[]; checks: Check[] };

const router = useRouter();
const { layers } = useMap();
const phone = usePhone();
const data = ref<Data | null>(null), err = ref(""), week = ref("");
const noteDraft = ref(""), noteBusy = ref(false);
const reports = ref<{ code: string; name: string; district: string | null; reportedAt: string; result: string; reason: string | null }[]>([]);
const mdOf = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8)}`;
const hhmm = (t: string) => hm(t).split(" ")[1];
const tot = computed(() => (data.value?.days ?? []).reduce((t, d) => ({ plan: t.plan + d.log.plan, done: t.done + d.log.doneBy, visits: t.visits + d.log.visits, pending: t.pending + d.log.pending, rejected: t.rejected + d.log.rejected }), { plan: 0, done: 0, visits: 0, pending: 0, rejected: 0 }));
const checksOn = (date: string) => data.value?.checks.filter((c) => c.date === date) ?? [];
const pendingChecks = computed(() => sync.jobs.filter((j) => j.kind === "checkin" || j.kind === "store-report"));
const resultsTxt = (xs: [string, number][]) => xs.map(([k, n]) => `${(RESULTS[k as ResultKey] ?? k).replaceAll(' · ', '，')} ${n}`).join("  ");
const stTxt = (r: string) => (r === "待复核" ? "待复核" : r === "驳回" ? "已驳回" : "有效");
const stCls = (r: string) => (r === "待复核" || r === "驳回" ? "org" : "");
const late = (c: Check) => new Date(c.serverTime).getTime() - new Date(c.time).getTime() > 3600_000;

let sequence = 0;
onBeforeUnmount(() => { sequence++; });
async function load() {
  const id = ++sequence;
  err.value = "";
  try {
    const [records, stores] = await Promise.all([
      phoneGet<Data>("/sales/records", week.value ? { week: week.value } : undefined, S.recordsKey),
      phoneGet<{ rows: typeof reports.value }>("/sales/store-reports", undefined, S.recordsKey),
    ]);
    if (id !== sequence) return;
    data.value = records;
    noteDraft.value = records.days.find((d) => d.today)?.note ?? "";
    reports.value = stores.rows;
  } catch (e) { if (id === sequence) err.value = (e as Error).message; }
}
watch([week, () => S.recordsKey], load, { immediate: true });
async function saveNote() {
  noteBusy.value = true;
  try { await api.post("/sales/day-note", { note: noteDraft.value }); showToast("备注已保存"); S.recordsKey++; }
  catch (e) { showToast((e as Error).message); } finally { noteBusy.value = false; }
}
const edit = (c: Check) => { S.sheet = { kind: "checkin", store: c.store.code, edit: { code: c.code, result: c.result, gapReason: c.gapReason, promisedDate: c.promisedDate, note: c.note, answers: c.answers } }; };

// 地图：只画本人片区
watch(() => S.rings, () => { layers.areas = S.rings.map((x) => ({ code: x.code, rings: x.rings, color: "var(--ink-2)", weight: 1.2, fillOpacity: 0.03, dash: "4 4" })); }, { immediate: true });
</script>

<style scoped>
.sales-records { gap: 8px; }
.sales-records .cc-h1 { font-size: 24px; line-height: 32px; margin-bottom: 8px; }
.sales-records .cc-h1 .ib { width: 32px; height: 32px; }
.sales-week-nav { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding-bottom: 12px; border-bottom: 1px solid var(--ln); }
.sales-spacer { flex: 1; }
.sales-details { border-bottom: 1px solid var(--ln); }
.sales-details > summary { list-style: none; cursor: pointer; display: flex; justify-content: space-between; gap: 8px; padding: 4px 0 12px; }
.sales-details > summary::-webkit-details-marker { display: none; }
.sales-details[open] > summary { padding-bottom: 12px; }
.sales-details :deep(.week-grid) { grid-template-columns: minmax(0, 1fr); gap: 16px; }
.sales-details :deep(.week-report) { padding-bottom: 12px; }
.sales-day-log { padding-top: 8px; }
.sales-day-log .sales-record-heading > span:first-child { font-size: 16px; font-weight: 600; color: var(--ink); }
.sales-record-heading { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
.sales-record-heading > b { min-width: 0; overflow-wrap: anywhere; }
.sales-record-heading > span { color: var(--ink-2); font-size: 13px; flex: none; }
.sales-review { margin-left: 6px; font-size: 13px; color: var(--ink-2); }
.sales-review.org { background: var(--t-org-bg); color: var(--t-org); padding: 2px 6px; border-radius: 4px; }
.sales-day-summary { color: var(--ink-2); font-size: 13px; margin-top: 4px; }
.sales-note-row { display: flex; gap: 8px; margin: 8px 0 0; }
.sales-note-row input { width: 0; min-width: 0; flex: 1; height: 32px; }
.sales-record { padding: 12px 14px; }
.sales-record .cc-sub { margin-top: 4px; }
.sales-record-result { margin-top: 4px; }
.sales-rejection { margin-top: 6px; color: var(--ink); background: var(--t-org-bg); border-radius: 4px; padding: 6px; }
.sales-record-photos { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.sales-record-photos :deep(.sales-photo-thumb) { width: 56px; height: 56px; border-radius: 8px; object-fit: cover; background: var(--surface-3); }
.sales-record-photos :deep(.sales-photo-thumb img) { width: 100%; height: 100%; border-radius: inherit; object-fit: cover; }
.sales-record-photos :deep(span.sales-photo-thumb) { display: grid; place-items: center; text-align: center; color: var(--ink-2); font-size: 13px; }
.sales-record audio { width: 100%; min-width: 0; height: 32px; margin-top: 6px; }
.sales-record-edit { margin-top: 8px; }
/* 手机 */
.sr-ph { gap: 12px; }
.sr-hd { display: flex; align-items: center; gap: 8px; }
.sr-hd b { font-size: 24px; line-height: 30px; }
.sr-lh { display: flex; justify-content: space-between; padding-bottom: 0; }
.sr-rec .ph-row { align-items: flex-start; }
.sr-rec + .sr-rec .ph-row { border-top: 1px solid var(--ln); }
.sr-rec:first-child .ph-row { border-top: 0; }
.sr-rec time { flex: none; width: 3em; padding-top: 1px; font-size: 14px; color: var(--ink-2); font-variant-numeric: tabular-nums; }
.sr-t { border: 0; background: none; padding: 0; font: inherit; color: var(--ink); text-align: left; cursor: pointer; }
.sr-st { flex: none; font-size: 13px; color: var(--ink-2); padding-top: 1px; }
.sr-st.bad, .sr-why.bad, .sr-bad { color: var(--t-red); }
.sr-why { margin: -4px 0 8px 3.75em; font-size: 13px; color: var(--ink-2); }
.sr-more { margin: -4px 0 10px 3.75em; font-size: 13px; color: var(--ink-2); }
.sr-more summary { cursor: pointer; min-height: 28px; }
.sr-rep { padding: 8px 0; border-top: 1px solid var(--ln); }
.sr-folds { margin-top: 8px; }
.sr-folds > details { border-top: 1px solid var(--ln); }
.sr-folds > details:last-child { border-bottom: 1px solid var(--ln); }
.sr-folds summary { list-style: none; display: flex; align-items: center; gap: 8px; min-height: 48px; font-size: 15px; cursor: pointer; }
.sr-folds summary::-webkit-details-marker { display: none; }
.sr-folds summary > :last-child { margin-left: auto; color: var(--ink-3); display: inline-flex; }
.sr-folds summary .cc-sub { margin-left: auto; }
.sr-folds summary .cc-sub + span { margin-left: 0; }
.sr-folds details > :not(summary) { margin-bottom: 12px; }
.sales-pending-heading, .sales-pending { padding: 8px 0; font-size: 13px; }
.sales-pending { border-bottom: 1px solid var(--ln); display: flex; flex-wrap: wrap; gap: 8px; }
</style>
