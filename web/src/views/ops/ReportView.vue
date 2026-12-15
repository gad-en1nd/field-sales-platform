<template>
  <div class="cc-page report-page"><div class="cc-in">
  <div class="cc-hd">
    <div><h1 class="cc-h1"><span class="ib" v-html="ic('barChart', 24)" />日报周报</h1><div class="cc-sub">本周 {{ weekLabel() }}  进行中</div></div>
    <span class="sp" />
    <span v-if="data" class="cc-seg sm">
      <button :class="{ on: !spCode }" @click="pick(null)">全员</button>
      <button v-for="p in data.people" :key="p.code" :class="{ on: spCode === p.code }" @click="pick(p.code)">{{ p.name }}</button>
    </span>
  </div>
  <div v-if="err" class="cc-empty">{{ err }}</div>
  <div v-else-if="!data" class="cc-empty">正在加载…</div>
  <div v-else class="report-content">
    <!-- 统计卡：两个板块共用，按所选范围算 -->
    <div class="cc-stats">
      <div class="cc-stat"><div class="k">本周完成</div><div class="v">{{ R.doneN }}<span class="cc-sub"> / {{ R.planN }}</span></div><div class="d">完成率 {{ pct(R.planN ? R.doneN / R.planN : null) }}  计划外 {{ R.outPlan }}</div></div>
      <div class="cc-stat"><div class="k">拜访</div><div class="v">{{ R.visits }}</div><div class="d">家次</div></div>
      <div class="cc-stat"><div class="k">见到负责人</div><div class="v">{{ pct(R.visits ? R.met / R.visits : null) }}</div><div class="d">有意向 {{ R.yes }}  约了下次 {{ R.follow }}</div></div>
      <div class="cc-stat"><div class="k">清单完整度</div><div class="v">{{ pct(R.full) }}</div><div class="d">有效拜访的平均</div></div>
      <div class="cc-stat"><div class="k"><span v-if="data.pending" class="cc-dot org" />待复核</div><div class="v">{{ data.pending }}</div><div class="d">{{ data.pending ? "去打卡复核处理" : "没有积压" }}</div></div>
    </div>

    <div class="report-section">
      <div class="cc-sechd"><h2 class="cc-h2">每人每天</h2><span class="cc-sub">已打卡 / 安排</span></div>
      <div class="report-table-scroll"><table class="cc-tb report-table">
        <thead><tr>
          <th>销售</th>
          <th v-for="(dt, d) in data.week.dates" :key="dt" class="report-center" :class="{ today: d === data.week.today }">周{{ DAYN[d] }} {{ mdOf(dt) }}</th>
          <th class="r">完成</th><th class="r">待复核率</th><th class="r">见到负责人</th><th class="r">清单</th>
        </tr></thead>
        <tbody>
          <tr v-for="p in rowsShown" :key="p.code" class="click" :class="{ on: spCode === p.code }" :data-rpt="spCode ? undefined : p.code" @click="spCode || pick(p.code)">
            <td class="nw"><span class="b">{{ p.name }}</span><div class="s2">{{ p.areas.join("、") || "无片区" }}</div></td>
            <td v-for="c in p.days" :key="c.d" class="report-center"><span class="report-cell" :class="cellCls(c)"><b>{{ cellNum(c) }}</b><i>{{ cellTxt(c) }}</i></span></td>
            <td class="r">{{ p.week.doneN }}/{{ p.week.planN }}</td><td class="r">{{ pct(p.week.pendRate) }}</td>
            <td class="r">{{ pct(p.week.visits ? p.week.met / p.week.visits : null) }}</td><td class="r">{{ pct(p.week.full) }}</td>
          </tr>
          <tr v-if="!rowsShown.length"><td colspan="12" class="cc-empty">还没有销售开号或分到片区</td></tr>
        </tbody>
      </table></div>
    </div>

    <template v-if="!spCode">
      <div class="report-section"><div class="cc-sechd"><h2 class="cc-h2">本周整体周报</h2></div><WeekReport :w="R" multi :title="`本周 ${weekLabel()}  进行中，周日 24 点后定稿`" /></div>
      <div class="report-section">
        <div class="cc-sechd"><h2 class="cc-h2">往周整体周报</h2><span class="cc-sub">周日 24 点后第一次打开时定稿，之后不再变</span></div>
        <details v-for="h in data.history" :key="h.monday" class="report-history" :open="opened.has(`week|${h.monday}`)" @toggle="tog(`week|${h.monday}`, $event)">
          <summary>{{ mdOf(h.monday) }} – {{ mdOf(h.sunday) }}  完成 {{ h.report.doneN }}/{{ h.report.planN }}  {{ pct(h.report.planN ? h.report.doneN / h.report.planN : null) }}  拜访 {{ h.report.visits }}  见到负责人 {{ pct(h.report.visits ? h.report.met / h.report.visits : null) }}</summary>
          <WeekReport :w="h.report" multi :title="`${mdOf(h.monday)} – ${mdOf(h.sunday)}  整体周报`" />
        </details>
      </div>
    </template>
    <template v-else-if="one">
      <div class="report-section">
        <div class="cc-sechd"><h2 class="cc-h2">日记录  {{ one.name }}</h2><span class="cc-sub">过了 24 点第一次打开时冻结，之后不再变</span></div>
        <details v-for="day in data.days" :key="day.date" class="report-day" :open="opened.has(`day|${spCode}|${day.date}`)" @toggle="tog(`day|${spCode}|${day.date}`, $event)">
          <summary>
            <div class="report-day-log">
              <div class="report-day-heading"><span>周{{ DAYN[day.d] }} {{ mdOf(day.date) }}{{ day.d === data.week.today ? "  今天（进行中）" : "" }}</span><span>{{ day.log.visits }} 家打卡</span></div>
              <div class="cc-sub">{{ planLine(day) }}{{ day.log.outPlan ? `  计划外 ${day.log.outPlan}` : "" }}{{ day.log.pending ? `  待复核 ${day.log.pending}` : "" }}{{ day.log.rejected ? `  驳回 ${day.log.rejected}` : "" }}</div>
              <div v-if="day.log.visits" class="cc-sub">{{ resultsTxt(day.log.results) }}  清单 {{ pct(day.log.full) }}{{ day.log.recN ? `  录音 ${day.log.recN} 段 ${mmss(day.log.recSeconds)}` : "" }}{{ day.log.km ? `  直线里程 ${km(day.log.km)}` : "" }}</div>
              <div v-if="day.note" class="cc-sub">备注：{{ day.note }}</div>
            </div>
          </summary>
          <div class="report-day-body">
            <details v-for="(x, i) in day.stores" :key="i" class="report-store" :open="opened.has(skey(day, x, i))" @toggle="tog(skey(day, x, i), $event)">
              <summary>
                <b>{{ x.store?.name ?? "（门店已不在库）" }}</b><span>{{ x.store?.district ?? "—" }}</span>
                <span class="cc-tag" :class="{ red: x.lane === '1', blue: x.lane === '2' || x.lane === '3', pur: x.lane === '4' || x.lane === '5', gry: x.lane === 'm' }">{{ x.lane ? LANE[x.lane]?.s ?? x.lane : "计划外" }}</span>
                <template v-if="lastOf(x)">{{ lastOf(x)!.review !== "驳回" && lastOf(x)!.review !== "待复核" ? "已打卡  " : "" }}{{ stShort(lastOf(x)!) }}<span>{{ resultText(lastOf(x)!.result) }}</span></template>
                <span v-else class="cc-mut">{{ day.d < data.week.today ? "没跑 顺延" : "还没跑" }}</span>
              </summary>
              <div class="cc-card report-store-detail">
                <h4 class="cc-h2">门店信息</h4>
                <div class="cc-kv">
                  <span>地址</span><span>{{ x.store?.address || "—" }}</span><span>高德电话</span><span>{{ x.store?.tel || "—" }}</span>
                  <span>营业时间</span><span>{{ x.store?.hours || "—" }}</span><span>合作状态</span><span>{{ x.store?.coop ?? "未知" }}</span>
                  <span>为什么去</span><span>{{ x.lane ? x.reason || "—" : "计划外拜访" }}</span>
                </div>
                <div v-for="c in x.checks" :key="c.code" class="report-check">
                  <h4 class="cc-h2">这次跑店情况  {{ hm(c.time) }}</h4>
                  <div class="cc-kv">
                    <span>状态</span><span>{{ stShort(c) }}</span><span>打卡时间</span><span>{{ hm(c.time) }}</span>
                    <span>距门店</span><span>{{ c.located && c.distanceM != null ? km(c.distanceM) : "无定位" }}</span>
                    <span>定位精度</span><span>{{ c.located && c.accuracyM != null ? `±${Math.round(c.accuracyM)} m` : "无定位" }}</span>
                    <span>拜访结果</span><span>{{ resultText(c.result) }}{{ c.gapReason ? `  保供预警原因：${c.gapReason}` : "" }}{{ c.promisedDate ? `  约 ${mdOf(c.promisedDate)}` : "" }}</span>
                    <span>备注</span><span>{{ c.note || "—" }}</span>
                    <span>录音</span><span>{{ c.recordings.n ? `${c.recordings.n} 段  ${mmss(c.recordings.seconds)}` : "无" }}</span>
                  </div>
                  <h4 class="cc-h2">拜访清单</h4>
                  <div v-if="qa(c).length" class="cc-kv"><template v-for="q in qa(c)" :key="q.n"><span>{{ q.n }}</span><span>{{ q.v }}</span></template></div>
                  <div v-else class="cc-sub">未填</div>
                  <div v-if="c.photos.length" style="display:flex;gap:6px;margin-top:8px">
                    <MediaPreview v-for="p in c.photos" :key="p.id" kind="photo" :id="p.id" :expired="p.expired" class="report-photo" />
                    <span class="cc-sub">{{ c.photos[0]!.takenAt ? `${hm(c.photos[0]!.takenAt)} 拍` : "读不到拍摄时间" }}</span></div>
                  <div v-else class="cc-sub" style="margin-top:6px">没有门头照</div>
                </div>
                <div v-if="!x.checks.length" class="report-check">这天没跑</div>
                <button v-if="x.store" class="cc-btn" @click="router.push(`/ops/store/${x.store.code}`)">打开门店详情</button>
              </div>
            </details>
            <div v-if="!day.stores.length" class="cc-empty">当天没有安排或打卡</div>
          </div>
        </details>
      </div>
      <div class="report-section"><div class="cc-sechd"><h2 class="cc-h2">个人周报  {{ one.name }}</h2></div><WeekReport :w="R" :title="`本周 ${weekLabel()}  进行中，周日 24 点后定稿`" /></div>
    </template>
  </div>
  </div></div>
</template>

<script setup lang="ts">
// 日报周报：右上角切“全员 / 某位销售”。所选范围放在网址 ?sp= 上，刷新不丢
import MediaPreview from "@/components/MediaPreview.vue";
import { computed, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api } from "@/api/client";
import WeekReport, { type WeekStat } from "@/components/WeekReport.vue";
import { city } from "@/session";
import { hm, ic, km, md, mmss, pct } from "@/ui";
import { weekLabel } from "@/week";
import { DAYN, FORM_FIELDS, LANE, RESULTS, type ResultKey, filled, showVal } from "@shared/visit";

type DayLog = { plan: number; doneBy: number; visits: number; outPlan: number; pending: number; rejected: number; results: [string, number][]; full: number | null; recN: number; recSeconds: number; km: number };
type Cell = { d: number; future: boolean; quota: number; plan: number } & Partial<DayLog>;
type Person = { code: string; name: string; color: string | null; avatarChar: string | null; areas: string[]; days: Cell[]; week: WeekStat };
type Check = {
  code: string; time: string; review: string; flags: string[]; inPlan: boolean; located: boolean; distanceM: number | null; accuracyM: number | null;
  result: string | null; note: string | null; gapReason: string | null; promisedDate: string | null; answers: Record<string, unknown>;
  recordings: { n: number; seconds: number }; photos: { id: number; takenAt: string | null; expired: boolean }[];
};
type StoreRow = {
  store: { code: string; name: string; address: string; district: string | null; tel: string | null; hours: string | null; coop: string | null } | null;
  lane: string | null; reason: string | null; checks: Check[];
};
type Day = { d: number; date: string; note: string | null; log: DayLog; plan: number; stores: StoreRow[] };
type Data = {
  week: { monday: string; dates: string[]; today: number; current: boolean }; pending: number;
  people: Person[]; report: WeekStat; history: { monday: string; sunday: string; report: WeekStat }[]; days: Day[];
};

const route = useRoute(), router = useRouter();
const data = ref<Data | null>(null), err = ref("");
const spCode = computed(() => (route.query.sp as string | undefined) || null);
const R = computed(() => data.value!.report);
const one = computed(() => data.value?.people.find((p) => p.code === spCode.value) ?? null);
const rowsShown = computed(() => spCode.value ? data.value!.people.filter((p) => p.code === spCode.value) : data.value!.people);

async function load() {
  try {
    data.value = await api.get<Data>("/ops/report", { city: city.value!.code, ...(spCode.value ? { sp: spCode.value } : {}) });
    const t = data.value.week.today;
    if (spCode.value && data.value.days.some((d) => d.d === t)) opened.add(`day|${spCode.value}|${data.value.week.dates[t]}`); // 今天默认展开
  } catch (e) { err.value = (e as Error).message; }
}
watch(spCode, load, { immediate: true });
const pick = (code: string | null) => router.replace({ query: code ? { sp: code } : {} });

// 折叠状态只留在本页内存里
const opened = reactive(new Set<string>());
const tog = (k: string, e: Event) => { if ((e.target as HTMLDetailsElement).open) opened.add(k); else opened.delete(k); };
const skey = (day: Day, x: StoreRow, i: number) => `store|${spCode.value}|${day.date}|${x.store?.code ?? i}`;

const mdOf = (ymd: string) => md(new Date(`${ymd}T00:00:00+08:00`));
const cellCls = (c: Cell) => {
  const t = data.value!.week.today;
  if (c.future) return "fut";
  return c.d === t ? "now" : !c.plan ? "fut" : c.doneBy! >= c.plan ? "full" : c.doneBy ? "part" : "zero";
};
const cellNum = (c: Cell) => c.future ? (c.quota ? `0/${c.plan}` : "—") : c.plan ? `${c.doneBy}/${c.plan}` : c.visits || "—";
const cellTxt = (c: Cell) => {
  if (c.future) return c.quota ? "未开始" : "休";
  if (c.d === data.value!.week.today) return "进行中";
  if (!c.plan) return c.visits ? "计划外" : "休";
  return c.doneBy! >= c.plan ? "完成" : c.doneBy ? `差 ${c.plan - c.doneBy!}` : "未跑";
};
const planLine = (day: Day) => {
  const t = data.value!.week.today, x = day.log;
  return `安排 ${x.plan}  跑了 ${x.doneBy}  ${day.d < t ? "没跑顺延" : "还剩"} ${x.plan - x.doneBy}`;
};
const resultText = (r: string | null) => r ? (RESULTS[r as ResultKey] ?? r).replaceAll(" · ", " ") : "—";
const resultsTxt = (xs: [string, number][]) => xs.map(([k, n]) => `${resultText(k === "—" ? null : k)} ${n}`).join("  ");
const stShort = (c: Check) => c.review === "驳回" ? "已驳回" : c.review === "待复核" ? `待复核  ${c.flags.join("、")}` : c.review === "无需" ? "有效" : c.review === "通过" ? "复核通过" : c.review;
const lastOf = (x: StoreRow) => x.checks[x.checks.length - 1] ?? null;
const qa = (c: Check) => FORM_FIELDS.filter((x) => filled(c.answers?.[x.id])).map((x) => ({ n: x.n, v: showVal(c.answers[x.id]) }));
</script>

<style scoped>
.report-photo :deep(img) { width: 96px; height: 96px; object-fit: cover; border-radius: 8px; }
.report-page { flex: 1; min-height: 0; overflow-y: auto; }
.report-page > .cc-in { gap: 20px; }
.report-page .cc-hd > .cc-seg { margin-left: auto; }
.report-content { display: flex; flex-direction: column; gap: 24px; min-width: 0; }
.report-content .cc-stats { grid-template-columns: repeat(5, minmax(0, 1fr)); }
.report-content .cc-stat { padding: 14px 16px; }
.report-content .cc-stat .v .cc-sub { font-size: 14px; font-weight: 400; }
.report-section { min-width: 0; }
.report-table-scroll { overflow-x: auto; }
.report-table { min-width: 1040px; }
.report-table td, .report-table th { padding-left: 8px; }
.report-table th:first-child { width: 146px; }
.report-table tr.on { box-shadow: inset 0 1px var(--blue-ln), inset 0 -1px var(--blue-ln); }
.report-center { text-align: center; }
.report-table th.report-center { text-align: center; }
.report-cell { display: flex; flex-direction: column; align-items: center; min-width: 64px; padding: 4px 0; border-radius: 6px; }
.report-cell b { font-size: 14px; font-weight: 500; font-variant-numeric: tabular-nums; }
.report-cell i { font-style: normal; font-size: 13px; color: var(--ink-2); }
.report-cell.now { background: var(--blue-bg); }
.report-cell.full { background: var(--sel); }
.report-cell.part, .report-cell.zero { background: var(--sel); }
.report-cell.fut { color: var(--ink-2); }
.report-history > summary, .report-day > summary { padding: 10px 0; border-top: 1px solid var(--ln); cursor: pointer; }
.report-history > summary { color: var(--ink-2); }
.report-history > summary::marker { color: var(--ink-2); }
.report-day-log { display: inline-flex; flex-direction: column; gap: 4px; width: calc(100% - 24px); vertical-align: top; }
.report-day-heading { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; font-weight: 500; }
.report-day-body { padding: 8px 0 16px; }
.report-store { margin: 8px 0; }
.report-store > summary { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 16px; border-radius: 8px; background: var(--sel); cursor: pointer; }
.report-store > summary::before { content: '›'; color: var(--ink-2); }
.report-store[open] > summary::before { transform: rotate(90deg); }
.report-store-detail { margin-top: 8px; }
.report-store-detail .cc-h2 { margin: 16px 0 8px; font-size: 14px; }
.report-store-detail > .cc-h2:first-child { margin-top: 0; }
.report-store-detail .cc-kv > span { min-width: 0; overflow-wrap: anywhere; }
.report-store-detail > .cc-btn { margin-top: 16px; }
.report-check { margin-top: 16px; border-top: 1px solid var(--ln); }
@media (max-width: 1199px) {
  .report-page { padding: 32px 24px 48px; }
  .report-content .cc-stats { grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); }
}
</style>
