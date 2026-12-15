<template>
  <div class="cc-side plan-side">
    <header class="cc-hd">
      <h1 class="cc-h1"><span class="ib" v-html="ic('calendar', 24)" />{{ isNext ? "下周计划" : "本周计划" }}</h1>
      <span class="sp" />
      <div class="cc-seg">
        <button :aria-pressed="!isNext" @click="setWeek(false)">本周</button>
        <button :aria-pressed="isNext" :disabled="data ? !data.week.nextOpen : true" :title="data?.week.nextOpen ? '' : '下周草稿还没到生成的日子'" @click="setWeek(true)">下周</button>
      </div>
    </header>
    <div v-if="err" class="cc-empty">{{ err }}</div>
    <div v-else-if="!data" class="cc-empty">正在加载…</div>
    <template v-else>
      <div class="sales-row">
        <div class="cc-seg sales-seg"><button v-for="p in data.people" :key="p.code" :aria-pressed="p.code === data.sp" :title="p.areas.length ? `${p.n} 张卡` : '还没有片区'" @click="pickSp(p.code)">{{ p.name }}</button></div>
        <span v-if="!phone" class="cc-mut">{{ me?.areas.join("、") || "无片区" }}<template v-if="P">，{{ isNext ? "下周" : "本周" }}已打卡 {{ doneN }} / {{ P.items.length }}</template></span>
        <span v-if="P?.status === '草稿'" class="cc-tag gry">草稿，下周一自动发布给销售</span>
      </div>
      <!-- 手机：已打卡数用大字 + 进度格，不套黑块 -->
      <div v-if="phone" class="pv-stat">
        <div class="ph-stat"><b>{{ P ? doneN : 0 }}</b><small>/ {{ P?.items.length ?? 0 }} 站</small><span class="sp" /><span class="sub">{{ isNext ? "下周" : "本周" }}已打卡<br>{{ me?.areas.join("、") || "无片区" }}</span></div>
        <div v-if="P?.items.length" class="ph-ticks"><i v-for="(it, k) in P.items" :key="k" :class="{ f: !!it.done }" /></div>
      </div>
      <label class="cc-search"><span v-html="ic('search')" /><input v-model="query" aria-label="搜索片区内门店" :placeholder="`在${me?.name ?? ''}的片区里搜门店`" autocomplete="off">
        <button v-if="query" class="cc-ibtn" title="清除" aria-label="清除搜索" @click="query = ''" v-html="ic('x')" /></label>
      <template v-if="P">
        <div class="days-overflow"><div class="quota-days">
          <div v-for="(v, d) in data.quota" :key="d" class="quota-day" :class="{ today: d === mark, on: day === d }"
            :title="`周${DAYN[d]} ${mdOf(data.week.dates[d]!)}：名额 ${v}，已排 ${on(d).length} 家${d < today ? '（已过，不能改）' : ''}`"
            role="button" tabindex="0" :aria-pressed="day === d" @click="day = day === d ? null : d" @keydown.enter.self.prevent="day = day === d ? null : d" @keydown.space.self.prevent="day = day === d ? null : d">
            <div class="day-label">{{ d === mark ? "今天" : `周${DAYN[d]}` }}</div><div class="cc-sub">{{ mdOf(data.week.dates[d]!) }}</div>
            <div class="quota-stepper" @click.stop>
              <button class="cc-ibtn" :disabled="busy || d < today || !v" :aria-label="`周${DAYN[d]}名额减一`" @click="setQuota(d, -1)" v-html="ic('minus', 14)" />
              <input class="quota-number" type="number" min="0" :max="QUOTA_MAX" :value="v" :disabled="busy || d < today" :aria-label="`周${DAYN[d]}名额`" @keydown.enter="blur($event)" @change="setDay(d, num($event))">
              <button class="cc-ibtn" :disabled="busy || d < today" :aria-label="`周${DAYN[d]}名额加一`" @click="setQuota(d, 1)" v-html="ic('plus', 14)" />
            </div>
            <div class="day-count">已排 {{ on(d).length }} <span v-if="on(d).length > v" class="cc-tag org">超名额</span></div>
          </div>
        </div></div>
        <div class="quota-summary">
          <button class="cc-btn sm" :class="{ 'all-days': day == null }" :aria-pressed="day == null" @click="day = null">全周</button>
          <label class="total-quota cc-sub">一周总名额 <input class="cc-input" type="number" min="0" :max="totalMax" :value="capAll" :disabled="busy" aria-label="一周总名额" @keydown.enter="blur($event)" @change="setTotal(num($event))"></label>
          <span class="cc-sub">{{ isNext ? "下周" : "今天起" }}已排 {{ futureN }} / 名额 {{ cap }}</span>
          <span class="cc-sub">{{ laneCounts }}</span>
        </div>
      </template>

      <template v-if="query.trim()">
        <div v-if="squeeze" class="cc-warn">
          <template v-if="squeeze.victim">名额已满（{{ squeeze.n }}/{{ squeeze.cap }}）。加入 <b>{{ squeeze.name }}</b> 会挤掉 <b>周{{ DAYN[squeeze.victim.day] }} {{ LANE[squeeze.victim.lane]?.s }} {{ squeeze.victim.name }}</b>，它回候选池。
            <div class="action-row"><button class="cc-btn pri" :disabled="busy" @click="add(squeeze.code, true)">仍要加入</button><button class="cc-btn" @click="squeeze = null">取消</button></div></template>
          <template v-else>名额已满（{{ squeeze.n }}/{{ squeeze.cap }}），剩下的都是保供、手动和已打卡的卡，请先删掉一张或加名额。<div class="action-row"><button class="cc-btn" @click="squeeze = null">知道了</button></div></template>
        </div>
        <label class="add-day"><span class="cc-sub">加到</span><select v-model.number="addDay" class="cc-select" aria-label="加到哪一天"><option v-for="d in addDays" :key="d" :value="d">周{{ DAYN[d] }} {{ mdOf(data.week.dates[d]!) }}{{ d === mark ? " 今天" : "" }}（已排 {{ on(d).length }} / 名额 {{ data.quota[d] }}）</option></select></label>
        <div v-if="searchFailed" class="cc-sub" role="alert">门店加载失败 <button class="cc-btn sm" @click="loadStores">重试</button></div>
        <div v-else-if="searching" class="cc-sub" role="status">正在加载门店…</div>
        <div v-else class="cc-sub">{{ me?.name }}的片区 {{ hits.length ? `${hits.length} 家匹配${hits.length > 8 ? "，列前 8" : ""}` : "没有匹配" }}</div>
        <ul class="search-results">
          <li v-for="s in hits.slice(0, 8)" :key="s.code" class="cc-card click search-result" :class="{ squeezed: squeeze?.code === s.code }" @click="openStore(s.code)">
            <span class="cc-mut" v-html="ic('mapPin')" />
            <div class="result-main"><b>{{ s.name }}</b><div class="cc-tags"><span class="cc-tag">{{ BIZ_LABEL[s.bizType ?? ""] ?? "其他" }}</span><span v-if="s.address" class="cc-tag address-tag">{{ dshort(s.address) }}</span><span class="cc-tag" :class="{ grn: ACTIVE_COOP.includes(s.coop ?? '') }">{{ ACTIVE_COOP.includes(s.coop ?? "") ? "已合作" : "未合作" }}</span></div></div>
            <span v-if="posOf(s.code)" class="cc-sub">{{ posOf(s.code) }}</span>
            <button v-else-if="P" class="cc-btn" :disabled="busy" @click.stop="add(s.code)"><span v-html="ic('plus', 14)" />加入</button>
          </li>
        </ul>
      </template>
      <template v-else-if="P">
        <div class="action-row route-actions"><button class="cc-btn pri md" :disabled="busy || !P.items.length" @click="act('/ops/plan/route', '已按顺路重排，按每天名额分天')"><span v-html="ic('route')" />顺路重排</button>
          <button v-if="P.routeSorted" class="cc-btn txt" :disabled="busy" @click="act('/ops/plan/unroute', '已恢复优先级顺序')">恢复优先级顺序</button>
          <span class="cc-sub">{{ P.routeSorted ? "已按路线分天" : "用卡片右侧 ↑↓ 调整顺序，可跨天" }}</span></div>
        <!-- 手机：每天一行小标题 + 胶囊；点胶囊出操作 -->
        <template v-if="phone">
          <section v-for="g in groups" :key="g.d" class="pv-day">
            <div class="ph-lh pv-lh"><span>{{ g.d === mark ? "今天" : `周${DAYN[g.d]}` }} {{ mdOf(data.week.dates[g.d]!) }}</span><span :class="{ over: g.xs.length > data.quota[g.d]! }">{{ g.xs.length }} 站 / 名额 {{ data.quota[g.d] }}</span></div>
            <div v-if="g.xs.length" class="ph-chips">
              <button v-for="(it, i) in g.xs" :key="it.id" class="ph-chip" :class="{ on: sel === it.id, ok: !!it.done, fresh: fresh.has(it.id) }" @click="pickCard(it)">
                <i class="ph-bul" :class="{ rd: it.lane === '1' && !it.done, ok: !!it.done }"><span v-if="it.done" v-html="ic('check', 14)" /><template v-else>{{ i + 1 }}</template></i><span>{{ it.store.name }}</span></button>
            </div>
            <div v-else class="cc-sub">这天没有安排</div>
            <template v-for="it in g.xs" :key="`a${it.id}`">
              <div v-if="sel === it.id" class="pv-acts">
                <div class="cc-sub">{{ LANE[it.lane]?.s ?? it.lane }}{{ it.salesEdit ? ` · 销售${it.salesEdit}` : "" }}{{ displayText(it.reason) ? ` · ${displayText(it.reason)}` : "" }}{{ it.done ? " · 已打卡" : "" }}{{ it.done?.review === "待复核" ? "（待复核）" : "" }}</div>
                <div class="action-row">
                  <button class="cc-btn sm" @click="openStore(it.store.code)">看门店</button>
                  <button class="cc-ibtn" aria-label="上移" :disabled="busy || !!it.done" @click="move(it, -1)" v-html="ic('arrowUp')" />
                  <button class="cc-ibtn" aria-label="下移" :disabled="busy || !!it.done" @click="move(it, 1)" v-html="ic('arrowDown')" />
                  <span class="sp" />
                  <button class="cc-btn txt sm" :disabled="busy || !!it.done" @click="remove(it)">{{ it.source === "手动" ? "移出计划" : isNext ? "下周跳过" : "本周跳过" }}</button>
                </div>
              </div>
            </template>
          </section>
        </template>
        <section v-for="g in phone ? [] : groups" :key="g.d" class="plan-group">
          <div class="cc-sechd group-heading"><h2 class="cc-h2">周{{ DAYN[g.d] }} {{ mdOf(data.week.dates[g.d]!) }}</h2><span v-if="g.d === mark" class="cc-tag blue">今天</span>
            <span class="cc-mut">{{ g.xs.length }} 站 / 名额 {{ data.quota[g.d] }}</span><span v-if="g.xs.length > data.quota[g.d]!" class="cc-tag org">超名额</span>
            <span class="sp" /><span class="cc-mut">{{ g.km ? `直线约 ${km(g.km)}` : "" }}</span></div>
          <div class="day-cards">
            <article v-for="(it, i) in g.xs" :key="it.id" class="cc-card click plan-card" :class="{ on: sel === it.id, fresh: fresh.has(it.id), completed: !!it.done }" @click="pickCard(it)">
              <span class="stop-number"><span v-if="it.done" aria-label="已打卡" v-html="ic('check')" /><template v-else>{{ i + 1 }}</template></span>
              <div class="card-main">
                <div class="store-heading"><span class="store-name">{{ it.store.name }}</span><span class="cc-tag lane-tag" :class="laneClass(it.lane)">{{ LANE[it.lane]?.s ?? it.lane }}</span></div>
                <div class="card-reason">{{ displayText(it.reason) || (it.lane === "m" ? (it.salesEdit === "添加" ? "销售自己添加" : "手动添加") : "") }}</div>
                <div class="cc-tags">
                  <span v-if="it.store.paused" class="cc-tag">高德标暂停营业</span>
                  <span class="cc-tag">{{ BIZ_LABEL[it.store.bizType ?? ""] ?? "其他" }}</span><span v-if="it.store.district" class="cc-tag">{{ it.store.district }}</span>
                  <span v-if="it.milk && it.milk.avg" class="cc-tag milk-tag">月均用奶 {{ it.milk.avg }} 箱 <span class="milk-spark" :title="`逐月用奶（箱）：${it.milk.months.join(' / ')}`"><i v-for="(v, k) in it.milk.months" :key="k" :class="{ last: k === it.milk.months.length - 1, zero: !v }" :style="{ height: `${Math.max(2, (v / Math.max(...it.milk.months, 1)) * 16)}px` }" /></span></span>
                  <span v-if="i && hop(g.xs[i - 1]!, it) != null" class="cc-tag">离上一站 {{ km(hop(g.xs[i - 1]!, it)!) }}</span>
                </div>
                <div v-if="it.fromSp || it.carried || it.day !== it.disp || it.salesEdit" class="cc-tags"><span v-if="it.salesEdit" class="cc-tag blue">销售{{ it.salesEdit }}</span><span v-if="it.fromSp" class="cc-tag">交接自{{ it.fromSp }}</span><span v-if="it.day !== it.disp" class="cc-tag" :class="{ org: !it.done }">{{ it.done ? "原排" : "顺延自" }}周{{ DAYN[it.day] }}</span></div>
                <div v-if="it.done" class="completed-label">已打卡 <span v-if="it.done.review === '待复核'" class="cc-tag org">待复核</span></div>
              </div>
              <div class="card-actions" @click.stop>
                <button class="cc-btn txt sm" :disabled="busy || !!it.done" @click="remove(it)">{{ it.source === "手动" ? "移出计划" : isNext ? "下周跳过" : "本周跳过" }}</button>
                <span class="move-actions"><button class="cc-ibtn" title="上移" aria-label="上移" :disabled="busy || !!it.done" @click="move(it, -1)" v-html="ic('arrowUp')" /><button class="cc-ibtn" title="下移" aria-label="下移" :disabled="busy || !!it.done" @click="move(it, 1)" v-html="ic('arrowDown')" /></span>
              </div>
            </article>
          </div>
          <div v-if="!g.xs.length" class="cc-empty">这天没有安排</div>
        </section>
        <div v-if="!P.items.length" class="cc-empty">{{ me?.areas.length ? "这周没有任务。" : "这位销售还没有分到片区，请先在“片区”里指派。" }}</div>
        <div v-if="P.lapsed.length" class="cc-warn">片区交接失效（已转给接手人或改为未分配）：{{ P.lapsed.join("、") }}</div>
        <div v-if="P.skipped.length" class="cc-warn">{{ isNext ? "下周" : "本周" }}已跳过：<template v-for="(s, k) in P.skipped" :key="s.id">{{ k ? "、" : "" }}{{ s.name }} <button class="cc-btn txt sm" :disabled="busy" @click="restore(s.id, s.name)">撤销</button></template></div>
        <details v-if="data.opsSignals.length" class="cc-warn ops-signals"><summary><b>未进计划的信号 {{ data.opsSignals.length }} 条</b></summary><ul><li v-for="(s, k) in data.opsSignals" :key="k"><b>{{ s.customer }}</b>{{ s.store && s.store !== s.customer ? `（${s.store}）` : "" }} {{ displayText(s.reason || s.kind) }}<div class="cc-sub">{{ displayText(s.why) }}</div></li></ul></details>
      </template>
      <div v-else class="cc-empty">{{ data.week.open ? "这位销售这周没有计划。" : "下周草稿还没到生成的日子。" }}</div>
    </template>
    <Teleport to="body"><div v-if="data && P" class="cc-legend plan-legend" aria-label="地图图例"><span><i class="cc-dot red" />保供预警</span><span><i class="cc-dot blue" />其他</span><span><i class="cc-dot" />已打卡</span><span class="cc-mut">数字为当天站序</span></div></Teleport>
  </div>
</template>

<script setup lang="ts">
// 本周计划。下周草稿生成后可看可改
import { usePhone } from "@/phone";
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api, cityRead } from "@/api/client";
import { type MapArea, type MapLine, type MapPin, useMap } from "@/map";
import { city } from "@/session";
import { dshort, esc, ic, km, md, showToast } from "@/ui";
import { QUOTA_MAX } from "@shared/checkin";
import { ACTIVE_COOP, BIZ_LABEL } from "@shared/tags";
import { DAYN, LANE } from "@shared/visit";

type Item = {
  id: number; store: { code: string; name: string; lng: number | null; lat: number | null; bizType: string | null; district: string | null; status: string; paused: boolean };
  lane: string; reason: string | null; source: string; salesEdit?: "添加" | "挪动" | null; fromSp: string | null; carried: boolean; day: number; disp: number;
  done: { day: number; review: string | null } | null; milk: { months: number[]; avg: number } | null;
};
type Plan = { status: string; publishedAt: string | null; routeSorted: boolean; items: Item[]; skipped: { id: number; name: string; lane: string }[]; lapsed: string[] };
type Data = {
  week: { monday: string; dates: string[]; today: number; current: boolean; open: boolean; nextOpen: boolean };
  people: { code: string; name: string; color: string | null; avatarChar: string | null; areas: string[]; districtIds: number[]; n: number }[];
  sp: string; quota: number[]; plan: Plan | null;
  opsSignals: { customer: string; kind: string; reason: string; store: string | null; why: string }[];
};
type Store = { code: string; name: string; bizType: string | null; address: string | null; lng: number | null; lat: number | null; status: string; scale: string | null; districtId: number | null; coop: string | null };
type Geo = { id: number; code: string; boundary: [number, number][][] | null };

// 仅用于显示：Canvas 图层需把共享 CSS 色值解析为实际颜色。
const mapColor = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const hex = (l: string) => mapColor(l === "1" ? "--t-red" : "--pri");
const laneClass = (l: string) => l === "1" ? "red" : l === "m" ? "gry" : ["4", "5"].includes(l) ? "pur" : "blue";
const displayText = (s: string | null | undefined) => (s ?? "").replace(/\s*·\s*/g, " ");
const mdOf = (s: string) => md(new Date(`${s}T00:00:00`));
const meters = (a: { lng: number; lat: number }, b: { lng: number; lat: number }) => {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
};

const route = useRoute(), router = useRouter();
const phone = usePhone();
const { layers, fit } = useMap();
const data = ref<Data | null>(null), err = ref(""), busy = ref(false);
const stores = shallowRef<Store[]>([]), geo = shallowRef<Geo[]>([]);
const day = ref<number | null>(null), sel = ref<number | null>(null), query = ref(""), fresh = ref(new Set<number>());
const addDay = ref(0);
const squeeze = ref<{ code: string; name: string; n: number; cap: number; victim: { id: number; name: string; lane: string; day: number } | null } | null>(null);
const isNext = computed(() => route.query.week === "next");
const spCode = computed(() => (route.query.sp as string | undefined) ?? null);

const P = computed(() => data.value?.plan ?? null);
const me = computed(() => data.value?.people.find((p) => p.code === data.value!.sp) ?? null);
/** 今天是周几（下周为 -1）；today 是能改的第一天 */
const mark = computed(() => data.value?.week.today ?? -1);
const today = computed(() => Math.max(0, mark.value));
const on = (d: number) => P.value?.items.filter((x) => x.disp === d) ?? [];
function allocDays(q0: number[], from: number) {
  let ds = [0, 1, 2, 3, 4, 5, 6].filter((d) => d >= from && q0[d]! > 0);
  if (!ds.length) ds = [0, 1, 2, 3, 4].filter((d) => d >= from);
  if (!ds.length) ds = [0, 1, 2, 3, 4, 5, 6].filter((d) => d >= from);
  return ds;
}
const fixed = computed(() => (data.value?.quota ?? []).slice(0, today.value).reduce((a, b) => a + b, 0));
const totalMax = computed(() => {
  const q0 = data.value?.quota;
  if (!q0) return 0;
  return fixed.value + allocDays(q0, today.value).length * QUOTA_MAX;
});
const capAll = computed(() => data.value!.quota.reduce((a, b) => a + b, 0));
const cap = computed(() => data.value!.quota.slice(today.value).reduce((a, b) => a + b, 0));
const futureN = computed(() => P.value!.items.filter((x) => !x.done || x.disp >= today.value).length);
const doneN = computed(() => P.value?.items.filter((x) => x.done).length ?? 0);
const laneCounts = computed(() => {
  const n = (k: string) => P.value!.items.filter((x) => x.lane === k).length;
  return ["1", "2", "3", "4", "5", "m"].filter((k) => n(k)).map((k) => `${LANE[k]!.s} ${n(k)}`).join("  ");
});
const pt = (it: Item) => (it.store.lng != null && it.store.lat != null ? { lng: it.store.lng, lat: it.store.lat } : null);
const hop = (a: Item, b: Item) => { const x = pt(a), y = pt(b); return x && y ? meters(x, y) : null; };
const groups = computed(() => (day.value == null ? [0, 1, 2, 3, 4, 5, 6] : [day.value]).map((d) => {
  const xs = on(d), ps = xs.map(pt).filter((x): x is { lng: number; lat: number } => !!x);
  return { d, xs, km: ps.length > 1 ? ps.reduce((t, p, i) => t + (i ? meters(ps[i - 1]!, p) : 0), 0) : 0 };
}).filter((g) => day.value != null || g.xs.length || data.value!.quota[g.d]));

const addDays = computed(() => [0, 1, 2, 3, 4, 5, 6].filter((d) => d >= today.value));
watch([day, today, query], () => { addDay.value = day.value != null && day.value >= today.value ? day.value : today.value; });
const hits = computed(() => {
  const q = query.value.trim().toLowerCase(), ds = new Set(me.value?.districtIds ?? []);
  if (!q) return [];
  return stores.value.filter((s) => s.districtId != null && ds.has(s.districtId) && ["在营", "疑似关店"].includes(s.status) && s.scale !== "全国连锁")
    .filter((s) => s.name.toLowerCase().includes(q) || (s.address ?? "").toLowerCase().includes(q));
});
const posOf = (code: string) => {
  const it = P.value?.items.find((x) => x.store.code === code);
  if (!it) return "";
  return `已在计划 周${DAYN[it.disp]} 第 ${on(it.disp).indexOf(it) + 1} 站`;
};

// 计划和路线已有所需坐标。仅在用户搜索时加载含地址的门店目录。
const searching = ref(false), searchFailed = ref(false);
async function loadStores() {
  if (searching.value || !city.value) return;
  searching.value = true;
  searchFailed.value = false;
  try { stores.value = await cityRead<Store[]>("/stores", city.value.code); }
  catch { searchFailed.value = true; }
  finally { searching.value = false; }
}
watch(() => !!query.value.trim(), (open) => {
  stores.value = [];
  squeeze.value = null;
  if (open) void loadStores();
});

let sequence = 0, alive = true;
onBeforeUnmount(() => { sequence++; alive = false; });
async function load() {
  const c = city.value!.code, id = ++sequence;
  try {
    const plan = await api.get<Data>("/ops/plan", { city: c, sp: spCode.value, week: isNext.value ? "next" : "cur" });
    if (id !== sequence) return;
    data.value = plan;
    if (!phone.value && !geo.value.length) {
      void cityRead<Geo[]>("/districts", c).then((areas) => {
        if (id !== sequence) return;
        geo.value = areas;
        if (!plan.plan?.items.some(pt)) fitPlan();
      }).catch(() => { if (id === sequence) showToast("区界加载失败，仍可查看计划"); });
    }
    err.value = "";
  } catch (e) { if (id === sequence) err.value = (e as Error).message; }
}
watch([spCode, isNext], async () => { day.value = null; sel.value = null; squeeze.value = null; await load(); fitPlan(); }, { immediate: true });

const pickSp = (code: string) => router.replace({ query: { ...route.query, sp: code } });
const setWeek = (next: boolean) => router.replace({ query: { ...route.query, week: next ? "next" : undefined } });
const openStore = (code: string) => router.push(`/ops/store/${code}`);
function pickCard(it: Item) {
  sel.value = sel.value === it.id ? null : it.id;
  const p = pt(it);
  if (sel.value && p) fit([[p.lng, p.lat]], 16);
}
const body = (x: object = {}) => ({ city: city.value!.code, sp: data.value!.sp, week: isNext.value ? "next" : "cur", ...x });
function flash(ids: number[]) { fresh.value = new Set(ids); setTimeout(() => { fresh.value = new Set(); }, 2500); }
async function run<T>(f: () => Promise<T>) {
  busy.value = true;
  try { return await f(); } catch (e) { showToast(esc((e as Error).message)); return null; } finally { busy.value = false; }
}

const num = (e: Event) => Math.round(Number((e.target as HTMLInputElement).value));
const blur = (e: Event) => (e.target as HTMLInputElement).blur();
/** 名额可自由改：±1、直接填某天、直接填一周总数 */
const setQuota = (d: number, delta: 1 | -1) => setDay(d, data.value!.quota[d]! + delta);
function setDay(d: number, v: number) {
  if (!Number.isFinite(v) || v < 0 || v > QUOTA_MAX) { showToast(`每天名额填 0–${QUOTA_MAX}`); return load(); }
  if (v === data.value!.quota[d]) return;
  const q = [...data.value!.quota]; q[d] = v;
  return saveQuota(q);
}
/** 改一周总数：今天以前的不动；差额按天分摊到今天及以后原本有名额的日子（都没有就周一到周五），多出的零头给前面的日子 */
function setTotal(t: number) {
  if (t === capAll.value) return;
  const q0 = data.value!.quota, from = today.value, fix = fixed.value, max = totalMax.value;
  if (!Number.isFinite(t) || t < fix || t > max) { showToast(`一周总名额填 ${fix}–${max}${fix ? `（今天以前的日子已占 ${fix} 家）` : ""}`); return load(); }
  const ds = allocDays(q0, from);
  const left = t - fix, base = Math.floor(left / ds.length), extra = left - base * ds.length;
  const q = q0.map((v, d) => (d < from ? v : ds.includes(d) ? base + (ds.indexOf(d) < extra ? 1 : 0) : 0));
  return saveQuota(q);
}
type QItem = { id: number; name: string; lane: string; day: number };
async function saveQuota(q: number[]) {
  const r = await run(() => api.post<{ quota: number[]; old: number[]; added: QItem[]; removed: QItem[]; over: number[] }>("/ops/plan/quota", body({ quota: q })));
  if (!r) return load();
  await load();
  if (r.added.length) flash(r.added.map((x) => x.id));
  const names = (xs: QItem[]) => xs.slice(0, 3).map((x) => `「${esc(x.name)}」`).join("") + (xs.length > 3 ? ` 等 ${xs.length} 家` : "");
  const parts = [`名额已改为 ${r.quota.reduce((a, b) => a + b, 0)} 家`];
  if (r.added.length) parts.push(`补了${names(r.added)}`);
  if (r.removed.length) parts.push(`${names(r.removed)}回候选池（不记跳过）`);
  if (r.over.length) parts.push(`${r.over.map((d) => `周${DAYN[d]}`).join("、")}剩下的是保供、手动或已打卡的卡，没挤，标“超名额”，请挪到别的天`);
  if (!r.added.length && q.some((v, d) => v > data.value!.quota[d]!)) parts.push("片区里没有更多候选店，没补卡");
  showToast(parts.join("；"), () => undoQuota(r.old, r.added.map((x) => x.id), r.removed.map((x) => x.id)));
}
async function undoQuota(quota: number[], added: number[], removed: number[]) {
  const r = await run(() => api.post<{ kept: number }>("/ops/plan/quota/undo", body({ quota, added, removed })));
  if (!r) return;
  await load();
  showToast(`名额已改回${r.kept ? `；${r.kept} 张已打卡的卡留在计划里` : ""}`);
}
async function add(code: string, force = false) {
  const s = stores.value.find((x) => x.code === code)!;
  const r = await run(() => api.post<{ full?: boolean; n?: number; cap?: number; victim?: { id: number; name: string; lane: string; day: number } | null; id?: number; day?: number; squeezed?: { name: string } | null; offPlan?: { code: string; day: number } | null }>(
    "/ops/plan/items", body({ store: code, day: addDay.value, force })));
  if (!r) return;
  if (r.full) { squeeze.value = { code, name: s.name, n: r.n!, cap: r.cap!, victim: r.victim ?? null }; return; }
  squeeze.value = null; query.value = "";
  await load(); flash([r.id!]);
  showToast(`已加入${esc(me.value?.name)}的计划「${esc(s.name)}」，排在周${DAYN[r.day!]}${r.squeezed ? `；「${esc(r.squeezed.name)}」回候选池` : ""}${r.offPlan ? `；这家店周${DAYN[r.offPlan.day]}有计划外拜访，到打卡复核补入后才计入完成数` : ""}`);
}
async function remove(it: Item) {
  const r = await run(() => api.post<{ kind: string }>(`/ops/plan/items/${it.id}/remove`));
  if (!r) return;
  await load();
  showToast(r.kind === "跳过" ? `已跳过「${esc(it.store.name)}」：${isNext.value ? "下周" : "本周"}不再推荐，并记录一次跳过` : `已移出「${esc(it.store.name)}」`, () => restore(it.id, it.store.name));
}
async function restore(id: number, name: string) {
  const r = await run(() => api.post(`/ops/plan/items/${id}/restore`));
  if (!r) return;
  await load(); flash([id]); showToast(`「${esc(name)}」回到计划里`);
}
async function move(it: Item, dir: 1 | -1) {
  const r = await run(() => api.post<{ day: number }>(`/ops/plan/items/${it.id}/move`, { dir }));
  if (!r) return;
  await load();
  if (r.day !== it.disp) showToast(`「${esc(it.store.name)}」挪到周${DAYN[r.day]}`);
}
async function act(path: string, msg: string) {
  const r = await run(() => api.post(path, body()));
  if (!r) return;
  await load(); fitPlan(); showToast(msg);
}

// 地图：图钉写当天站序，已打卡显示白勾；非所选天画灰点。每天一条蓝色路线，其他天用虚线。
function draw() {
  if (phone.value) return;
  const p = P.value, f = day.value;
  const ds = new Set(me.value?.districtIds ?? []);
  layers.areas = geo.value.filter((g) => g.boundary && ds.has(g.id)).map((g): MapArea => ({ code: g.code, rings: g.boundary!, color: mapColor("--ink-2"), weight: 1.2, fillOpacity: 0.04, dash: "4 4" }));
  if (!p) { layers.pins = []; layers.dots = []; layers.lines = []; return; }
  const pins: MapPin[] = [];
  layers.dots = p.items.filter((it) => pt(it) && f != null && it.disp !== f).map((it) => ({ id: it.store.code, ...pt(it)!, radius: 5, color: mapColor("--surface"), weight: 1.2, fillColor: mapColor("--ink-2"), fillOpacity: 0.9, tooltip: `周${DAYN[it.disp]} ${it.store.name}` }));
  for (const it of p.items) {
    const xy = pt(it);
    if (!xy || (f != null && it.disp !== f)) continue;
    const n = on(it.disp).indexOf(it) + 1;
    pins.push({ id: it.store.code, ...xy, color: hex(it.lane), text: String(n), iconHtml: it.done ? ic("check", 14) : undefined,
      cls: `${sel.value === it.id ? "sel " : ""}${it.done ? "done " : ""}`,
      tooltip: `周${DAYN[it.disp]} 第 ${n} 站 ${it.store.name}${it.done ? " 已打卡" : ""}` });
  }
  layers.pins = pins;
  layers.lines = (f == null ? [0, 1, 2, 3, 4, 5, 6] : [f]).map((d): MapLine | null => {
    const q = on(d).map(pt).filter((x): x is { lng: number; lat: number } => !!x).map((x): [number, number] => [x.lng, x.lat]);
    if (q.length < 2) return null;
    return d === data.value!.week.today || f != null ? { points: q, color: mapColor("--pri"), weight: 3.5, opacity: 0.85 } : { points: q, color: mapColor("--pri"), weight: 2, opacity: 0.6, dash: "5 6" };
  }).filter((x): x is MapLine => !!x);
}
function fitPlan() {
  if (!alive || phone.value) return;
  const its = P.value?.items.filter((x) => pt(x)) ?? [], f = day.value;
  const dz = its.filter((x) => f == null || x.disp === f), ps = (dz.length ? dz : its).map((x): [number, number] => [x.store.lng!, x.store.lat!]);
  if (ps.length) return fit(ps, 15);
  const ds = new Set(me.value?.districtIds ?? []);
  const area = geo.value.filter((g) => g.boundary && ds.has(g.id)).flatMap((g) => g.boundary!.flat());
  fit(area.length ? area : undefined, 13);
}
watch([data, day, sel, geo], draw, { deep: false });
watch(day, fitPlan);
layers.onPin = openStore;
layers.onDot = openStore;
</script>

<style scoped>
.plan-side > * { flex-shrink: 0; }
.plan-side { flex: 1; min-height: 0; overflow-y: auto; }
.sales-row, .quota-summary, .action-row, .add-day { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.sales-seg button { padding: 0 14px; }
.days-overflow { overflow-x: auto; flex-shrink: 0; }
.quota-days { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 6px; min-width: 560px; }
.quota-day { border: 1px solid var(--ln); border-radius: 8px; padding: 8px; cursor: pointer; }
.quota-day.today { background: var(--blue-bg); border-color: transparent; }
.quota-day.on { box-shadow: inset 0 0 0 1px var(--blue-ln); }
.day-label { font-size: 13px; font-weight: 500; }
.quota-stepper { display: flex; align-items: center; justify-content: space-between; margin-top: 6px; gap: 2px; }
.quota-stepper .cc-ibtn { width: 24px; height: 24px; padding: 0; background: var(--act); flex: none; }
.quota-number { appearance: textfield; width: 24px; min-width: 0; padding: 0; border: 0; background: transparent; text-align: center; font-size: 16px; font-weight: 600; color: var(--ink); }
.quota-number::-webkit-inner-spin-button, .quota-number::-webkit-outer-spin-button { appearance: none; margin: 0; }
.day-count { margin-top: 4px; text-align: center; font-size: 13px; color: var(--ink-2); }
.day-count .cc-tag { height: 18px; padding: 0 3px; font-size: 11px; }
.quota-summary { gap: 6px 12px; }
.total-quota { display: inline-flex; align-items: center; gap: 6px; }
.total-quota input { width: 64px; height: 28px; padding: 0 6px; }
.all-days { background: var(--blue-bg); border-color: var(--blue-ln); }
.route-actions { margin: 0; }
.action-row { margin-top: 8px; }
.route-actions .cc-sub { margin-left: auto; }
.group-heading { flex-wrap: wrap; min-height: 36px; }
.day-cards, .search-results { display: flex; flex-direction: column; gap: 8px; }
.plan-card { display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; gap: 10px; padding: 12px 14px; }
.stop-number { color: var(--ink-2); line-height: 22px; }
.stop-number :deep(svg) { margin-top: 3px; }
.store-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; }
.store-name { font-size: 15px; font-weight: 500; }
.card-main, .result-main { min-width: 0; }
.card-reason { margin-top: 2px; }
.card-actions { display: flex; align-items: center; gap: 2px; }
.move-actions { display: flex; }
.completed .store-name, .completed .card-reason { color: var(--ink-2); }
.completed .lane-tag { padding: 0; border: 0; background: transparent; color: var(--ink-2); }
.completed-label { margin-top: 6px; font-size: 13px; color: var(--ink-2); }
.cc-ibtn:disabled { opacity: .45; cursor: not-allowed; }
.milk-tag { gap: 6px; }
.milk-spark { display: inline-flex; align-items: flex-end; gap: 2px; height: 16px; }
.milk-spark i { width: 3px; background: var(--ln-2); }
.milk-spark i.last { background: var(--blue); }
.milk-spark i.zero { background: var(--ln); }
.fresh { animation: plan-flash 2.5s ease-out; }
@keyframes plan-flash { from { background: var(--blue-bg); } }
.search-results { list-style: none; margin: 0; padding: 0; }
.search-result { display: flex; align-items: center; gap: 10px; }
.search-result .result-main { flex: 1; }
.address-tag { height: auto; min-height: 22px; white-space: normal; }
.squeezed { background: var(--t-org-bg); }
.ops-signals ul { margin: 8px 0 0; padding-left: 20px; }
.ops-signals li + li { margin-top: 10px; }
.plan-legend { position: fixed; left: calc(var(--nav-w) + var(--side-w) + 16px); bottom: 16px; max-width: calc(100vw - var(--nav-w) - var(--side-w) - 32px); }
.plan-legend .cc-dot:not(.red):not(.blue) { background: var(--ink-2); }
/* 手机：选中一律黑底白字 */
.pv-stat { display: flex; flex-direction: column; gap: 10px; }
.pv-lh { display: flex; justify-content: space-between; gap: 8px; }
.pv-lh .over { color: var(--t-red); }
.pv-day { display: flex; flex-direction: column; gap: 8px; }
.pv-acts { display: flex; flex-direction: column; gap: 4px; padding: 8px 0 0; border-top: 1px solid var(--ln); }
.pv-acts .action-row { margin-top: 0; gap: 4px; }
.pv-acts .sp { flex: 1; }
@media (max-width: 767px) {
  .cc-hd .ib { display: none; }
  .quota-days { min-width: 0; grid-template-columns: repeat(7, 116px); }
  .quota-stepper { gap: 0; }
  .quota-number { width: 20px; flex: none; }
  .quota-day.today { background: var(--sel); }
  .quota-day.on { background: var(--sign); border-color: var(--sign); box-shadow: none; color: #fff; }
  .quota-day.on .cc-sub, .quota-day.on .day-count { color: rgba(255, 255, 255, .6); }
  .quota-day.on .quota-number { color: #fff; }
  .quota-day.on .quota-stepper .cc-ibtn { background: rgba(255, 255, 255, .16); color: #fff; }
  .all-days { background: var(--sign); border-color: var(--sign); color: #fff; }
}
@media (max-width: 1199px) {
  .plan-side { padding: 24px; }
  .plan-card { grid-template-columns: 20px minmax(0, 1fr); }
  .card-actions { grid-column: 2; justify-content: flex-end; }
  .route-actions .cc-sub { width: 100%; margin-left: 0; }
  .cc-h1 { font-size: 28px; }
}
</style>
