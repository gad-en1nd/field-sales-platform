<template>
  <div class="cc-side sales-route">
    <SalesHead :search="!phone" :phone="phone" @searching="searching = $event" />
    <template v-if="phone">
      <div class="sr-top">
        <b>{{ h && S.day != null ? (S.day === h.week.today ? "今天" : `周${DAYN[S.day]}`) + ` ${mdOf(h.week.dates[S.day]!)}` : "本周全部" }}</b>
        <span v-if="h?.plan" class="sr-wk">本周 {{ doneN }}/{{ items.length }}</span>
        <span class="sp" />
        <button v-if="h?.plan" class="cc-btn sm" @click="router.push('/sales/plan')"><span v-html="ic('calendar', 16)" />排计划</button>
        <button class="cc-btn sm" @click="openMap"><span v-html="ic('map', 16)" />地图</button>
      </div>
      <div class="sr-search">
        <button class="cc-search sr-sbox" @click="router.push('/sales/search')"><span v-html="ic('search', 16)" />搜门店或地址</button>
        <button class="cc-btn sr-add" aria-label="上报新店" title="上报新店" @click="S.sheet = { kind: 'report' }" v-html="ic('plus', 18)" />
      </div>
    </template>
    <template v-if="!searching">
      <div v-if="changed" class="cc-tip sales-notice">
        <span>本周计划有调整{{ changed }}</span>
        <button class="cc-btn" @click="ackChange">知道了</button>
      </div>
      <section v-if="!phone" class="sales-progress">
        <div>
          <span class="cc-sub">本周已打卡</span>
          <b>{{ doneN }} / {{ items.length }}</b>
        </div>
        <div class="sales-progress-track" role="progressbar" :aria-valuenow="doneN" :aria-valuemax="items.length" aria-valuemin="0" aria-label="本周已打卡">
          <i :style="{ width: `${items.length ? (doneN / items.length) * 100 : 0}%` }" />
        </div>
      </section>
      <div v-if="h && phone" class="ph-days">
        <button v-for="(x, d) in DAYN" :key="d" :class="{ on: S.day === d }" :aria-pressed="S.day === d" @click="S.day = S.day === d ? null : d">
          {{ d === h.week.today ? "今天" : x }}<i>{{ dayItems(d).filter((it) => it.done).length }}/{{ dayItems(d).length }}</i>
        </button>
      </div>
      <div v-if="h && !phone" class="sales-week">
        <button v-for="(x, d) in DAYN" :key="d" :class="{ on: S.day === d, today: d === h.week.today }" :aria-pressed="S.day === d" :title="`周${x} ${mdOf(h.week.dates[d]!)}`" @click="S.day = d">
          <b>{{ d === h.week.today ? "今天" : `周${x}` }}</b>
          <span>{{ dayItems(d).filter((it) => it.done).length }}/{{ dayItems(d).length }}</span>
        </button>
      </div>
      <div v-if="!phone" class="sales-week-all">
        <button v-if="h?.plan" class="cc-btn txt" @click="router.push('/sales/plan')"><span v-html="ic('calendar', 16)" />排计划</button>
        <button class="cc-btn txt" :aria-pressed="S.day == null" @click="S.day = null">全周 {{ doneN }}/{{ items.length }}</button>
      </div>
      <div v-if="!h" class="cc-empty">{{ S.err || "正在加载…" }}</div>
      <div v-else-if="!h.plan" class="cc-empty">本周计划还没发布{{ h.areas.length ? "" : "；你还没有分到片区，请联系运营" }}。</div>
      <template v-if="phone && h?.plan">
        <section v-for="d in shownDays" :key="d" class="sr-day">
          <div v-if="S.day == null" class="ph-cap"><b>{{ d === h.week.today ? "今天" : `周${DAYN[d]}` }} {{ mdOf(h.week.dates[d]!) }}</b><span>{{ dayItems(d).length }} 站</span></div>
          <template v-if="S.day != null && nextOf(d)">
            <section class="ph-sign">
              <div class="top"><button class="nm" @click="open(nextOf(d)!.store.code)">{{ nextOf(d)!.store.name }}</button><a class="go" :href="navUrl(nextOf(d)!)" target="_blank" rel="noopener" aria-label="导航" v-html="ic('arrowUpRight')" /></div>
              <div class="bot">
                <i class="ph-bul" :class="{ rd: nextOf(d)!.lane === '1' }">{{ posOf(nextOf(d)!).n }}</i>
                <span class="more"><i v-for="x in afterNext(d)" :key="x.id" class="ph-bul sm" :class="{ rd: x.lane === '1' }">{{ posOf(x).n }}</i></span>
                <span class="sp" />
                <button class="cta" @click="S.sheet = { kind: 'checkin', store: nextOf(d)!.store.code }">到店打卡</button>
              </div>
            </section>
            <div v-if="dayItems(d).length > 1" class="ph-cap"><span>其余 {{ dayItems(d).length - 1 }} 站</span><button v-if="S.day != null" @click="S.day = null">看全周</button></div>
          </template>
          <div class="ph-chips">
            <button v-for="(it, i) in dayItems(d).filter((x) => S.day == null || x !== nextOf(d))" :key="it.id" class="ph-chip" :class="{ ok: !!it.done }" @click="open(it.store.code)">
              <i class="ph-bul" :class="{ ok: !!it.done, rd: !it.done && it.lane === '1' }"><span v-if="it.done" v-html="ic('check', 14)" /><template v-else>{{ S.day == null ? i + 1 : posOf(it).n }}</template></i><span>{{ it.store.name }}</span>
            </button>
          </div>
          <div v-if="!dayItems(d).length" class="cc-empty">这天没有安排{{ d >= h.week.today ? "；去别的店打卡算计划外" : "" }}</div>
        </section>
      </template>
      <section v-for="d in h?.plan && !phone ? shownDays : []" :key="d" class="sales-day">
        <div class="cc-sechd sales-day-heading">
          <b>周{{ DAYN[d] }} {{ mdOf(h!.week.dates[d]!) }}</b>
          <span v-if="d === h!.week.today" class="cc-tag blue">今天</span>
          <span class="cc-sub">{{ dayItems(d).length }} 站</span>
          <span class="sp" />
          <span v-if="dist(dayItems(d)) > 0" class="cc-sub">直线约 {{ km(dist(dayItems(d))) }}</span>
        </div>
        <article v-for="(it, i) in dayItems(d)" :key="it.id" class="cc-card click sales-route-card" :class="{ on: S.sel === it.store.code, 'sales-done': !!it.done }" tabindex="0" role="link" @click="pick(it.store.code)" @keydown.enter="pick(it.store.code)">
          <span class="sales-stop">
            <span v-if="it.done" v-html="ic('check', 14)" />
            <template v-else>{{ i + 1 }}</template>
          </span>
          <div class="sales-route-info">
            <div class="sales-route-title">
              <b>{{ it.store.name }}</b>
              <span class="cc-tag" :class="laneClass(it.lane)">{{ LANE[it.lane]?.s ?? it.lane }}</span>
            </div>
            <p>{{ nodot(it.reason) || (it.salesEdit === "添加" ? "自己加的" : "运营手动添加") }}</p>
            <div class="cc-tags">
              <span v-if="it.store.paused" class="cc-tag org">高德标暂停营业</span>
              <span v-if="it.store.district" class="cc-tag">{{ dshort(it.store.district) }}</span>
              <span v-if="i > 0" class="cc-tag">离上一站 {{ km(meters([dayItems(d)[i - 1]!.store.lng, dayItems(d)[i - 1]!.store.lat], [it.store.lng, it.store.lat])) }}</span>
              <span v-if="it.fromSp" class="cc-tag">交接自{{ it.fromSp }}</span>
              <span v-if="it.done && it.done.day !== it.day" class="cc-tag">原排周{{ DAYN[it.day] }}</span>
              <span v-else-if="!it.done && it.disp !== it.day" class="cc-tag org">顺延自周{{ DAYN[it.day] }}</span>
            </div>
          </div>
          <div v-if="phone && !it.done && it.store.status !== '下线'" class="sr-acts" @click.stop @keydown.enter.stop>
            <a class="cc-btn sm" :href="navUrl(it)" target="_blank" rel="noopener"><span v-html="ic('navigation', 16)" />导航</a>
            <button class="cc-btn sm pri" @click="S.sheet = { kind: 'checkin', store: it.store.code }">到店打卡</button>
          </div>
          <div class="sales-route-status">
            <span>{{ it.store.status === '下线' ? '已下线' : it.done ? '已打卡' : '待去' }}</span>
            <span v-if="it.done?.review === '待复核'" class="cc-tag org">待复核</span>
          </div>
        </article>
        <div v-if="!dayItems(d).length" class="cc-empty">这天没有安排{{ d >= h!.week.today ? "；去别的店打卡算计划外" : "" }}</div>
      </section>
      <div v-if="S.stale" class="cc-warn">现在离线，显示的是上次打开时的路线。</div>
    </template>
  </div>
  <Teleport to="body">
    <!-- 手机地图模式：顶上回列表、切日子；底部浮卡，‹ › 按站序切 -->
    <template v-if="phone && S.mapMode">
      <div class="sr-mtop">
        <button class="sr-pill" @click="S.mapMode = false"><span v-html="ic('list', 16)" />列表</button>
        <span class="sp" />
        <button class="sr-pill" :disabled="!stopDays.length" @click="nextDay">{{ dayPill }}<span v-html="ic('chevronRight', 16)" /></button>
      </div>
      <section v-if="selected" class="ph-sign sr-fsign">
        <div class="eb">第 {{ stepIdx + 1 }} 站，共 {{ stepList.length }} 站</div>
        <div class="top"><button class="nm" @click="open(selected.store.code)">{{ selected.store.name }}</button><a class="go" :href="navUrl(selected)" target="_blank" rel="noopener" aria-label="导航" v-html="ic('arrowUpRight')" /></div>
        <div class="bot">
          <button class="stp flip" aria-label="上一站" :disabled="stepIdx <= 0" @click="step(-1)" v-html="ic('chevronRight', 18)" />
          <i class="ph-bul" :class="{ ok: !!selected.done, rd: !selected.done && selected.lane === '1' }"><span v-if="selected.done" v-html="ic('check', 14)" /><template v-else>{{ stepIdx + 1 }}</template></i>
          <button class="stp" aria-label="下一站" :disabled="stepIdx >= stepList.length - 1" @click="step(1)" v-html="ic('chevronRight', 18)" />
          <span class="sp" />
          <button v-if="selected.done" class="cta" @click="open(selected.store.code)">看门店</button>
          <button v-else class="cta" :disabled="selected.store.status === '下线'" @click="S.sheet = { kind: 'checkin', store: selected.store.code }">到店打卡</button>
        </div>
      </section>
      <div v-else class="sr-maphint">{{ stopDays.length ? "点图钉看这家店" : "本周还没有安排" }}</div>
    </template>
    <div v-if="!phone" class="cc-legend sales-map-legend">
      <span>
        <i class="cc-dot red" />
        保供预警
      </span>
      <span>
        <i class="cc-dot blue" />
        其他
      </span>
      <span>
        <i class="cc-dot sales-dot-done" />
        已打卡
      </span>
    </div>
    <article v-if="!phone && selected" class="cc-card sales-map-card">
      <div class="sales-preview-meta">
        <span class="cc-tag" :class="laneClass(selected.lane)">{{ LANE[selected.lane]?.s ?? selected.lane }}</span>
        <span>第 {{ posOf(selected).n }} 站</span>
        <span v-if="previous" class="sales-preview-distance">离上一站 {{ km(meters([previous.store.lng, previous.store.lat], [selected.store.lng, selected.store.lat])) }}</span>
        <button class="cc-ibtn" title="关闭预览" @click="S.sel = null" v-html="ic('x')" />
      </div>
      <h2>
        <a @click="open(selected.store.code)">{{ selected.store.name }}</a>
      </h2>
      <p>{{ nodot(selected.reason) || '运营手动添加' }}</p>
      <div class="cc-tags">
        <span v-if="selected.store.district" class="cc-tag">{{ dshort(selected.store.district) }}</span>
        <span v-if="selected.done" class="cc-tag">已打卡</span>
        <span v-if="selected.store.paused" class="cc-tag org">高德标暂停营业</span>
      </div>
      <div class="sales-preview-todo">
        <div class="cc-sub">做什么</div>
        <p>{{ todoOf(selected.lane, false).act }}</p>
      </div>
      <button class="cc-btn pri lg wide" @click="S.sheet = { kind: 'checkin', store: selected.store.code }">到店打卡</button>
      <div class="sales-preview-actions">
        <a class="cc-btn" :href="`https://uri.amap.com/navigation?to=${selected.store.lng},${selected.store.lat},${encodeURIComponent(selected.store.name)}&mode=car&callnative=1`" target="_blank" rel="noopener">
          <span v-html="ic('navigation')" />
          导航
        </a>
        <button v-if="rec.active?.store === selected.store.code" class="cc-btn" @click="stopRec">停止录音 {{ mmss(rec.active.sec) }}</button>
        <button v-else class="cc-btn" :disabled="!!rec.active || rec.starting" @click="startRec(selected.store.code, selected.store.name)">
          <span v-html="ic('mic')" />
          {{ rec.starting ? '正在打开麦克风…' : '开始录音' }}
        </button>
      </div>
    </article>
  </Teleport>
</template>

<script setup lang="ts">
import { accountScope, readAccountValue, writeAccountValue } from "@/adapters/web/account";
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { type MapLine, type MapPin, useMap } from "@/map";
import { dshort, ic, km, mmss, nodot } from "@/ui";
import { usePhone } from "@/phone";
import { dayItems, itemOf, type PlanItem, posOf, S } from "@/sales/state";
import { meters } from "@shared/geo";
import { DAYN, LANE } from "@shared/visit";
import { todoOf } from "@shared/checkin";
import { rec, startRec, stopRec } from "@/sales/recording";
import SalesHead from "./SalesHead.vue";

const router = useRouter();
const { layers, fit } = useMap();
const phone = usePhone();
const searching = ref(false);
const h = computed(() => S.home);
const items = computed(() => h.value?.plan?.items ?? []);
const doneN = computed(() => items.value.filter((it) => it.done).length);
const shownDays = computed(() => S.day == null ? [0, 1, 2, 3, 4, 5, 6].filter((d) => dayItems(d).length || (h.value?.quota[d] ?? 0) > 0) : [S.day]);
const dist = (xs: PlanItem[]) => xs.reduce((t, it, i) => t + (i ? meters([xs[i - 1]!.store.lng, xs[i - 1]!.store.lat], [it.store.lng, it.store.lat]) : 0), 0);
const mdOf = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8)}`;
const laneHex = (l: string) => l === "1" ? "var(--t-red)" : "var(--pri)";
const laneClass = (l: string) => l === "1" ? "red" : l === "2" || l === "3" ? "blue" : l === "4" || l === "5" ? "pur" : "gry";
const selected = computed(() => S.sel ? itemOf(S.sel) : null);
const previous = computed(() => { const it = selected.value; return it ? dayItems(it.disp)[posOf(it).n - 2] ?? null : null; });
const open = (code: string) => { S.sel = code; router.push(`/sales/store/${code}`); };
/** 电脑上点卡片只选中（地图右下浮出门店卡，点店名再进门店页）；手机上直接进门店页 */
const pick = (code: string) => { if (phone.value) open(code); else S.sel = code; };

// 地图：只画本人片区；今天蓝实线，其他天灰虚线；点图钉进门店
watch([items, () => S.day, () => S.sel], () => {
  const ds = S.day == null ? [0, 1, 2, 3, 4, 5, 6] : [S.day];
  const pins: MapPin[] = [], lines: MapLine[] = [];
  for (const d of ds) {
    const xs = dayItems(d);
    xs.forEach((it, i) => pins.push({ id: it.store.code, lng: it.store.lng, lat: it.store.lat,
      color: laneHex(it.lane), text: String(i + 1), iconHtml: it.done ? ic("check", 14) : undefined,
      cls: [it.done ? "done" : "", S.sel === it.store.code ? "sel" : ""].filter(Boolean).join(" "),
      tooltip: `周${DAYN[d]} 第 ${i + 1} 站 ${it.store.name}` }));
    if (xs.length > 1) lines.push(d === h.value?.week.today
      ? { points: xs.map((it) => [it.store.lng, it.store.lat]), color: "var(--pri)", weight: 3 }
      : { points: xs.map((it) => [it.store.lng, it.store.lat]), color: "var(--ink-2)", weight: 2, dash: "6 6", opacity: 0.7 });
  }
  layers.pins = pins; layers.lines = lines;
  // 手机地图模式：点图钉只换浮卡，点浮卡上的店名再进门店页
  layers.onPin = (code) => { if (phone.value) S.sel = code; else open(code); };
}, { immediate: true });
watch(() => S.rings, () => {
  layers.areas = S.rings.map((r) => ({ code: r.code, rings: r.rings, color: "var(--ink-2)", weight: 1.2, fillOpacity: 0.03, dash: "4 4", center: r.center, label: dshort(r.name) }));
}, { immediate: true });
let fitted = "";
watch([items, () => S.day, () => S.rings.length], () => {
  const pts = (S.day == null ? items.value : dayItems(S.day)).map((it): [number, number] => [it.store.lng, it.store.lat]);
  const k = `${S.day}|${pts.join()}|${S.rings.length}`;
  if (k === fitted) return;
  fitted = k;
  fit(pts.length ? pts : S.rings.flatMap((r) => r.rings.flat()), 15);
}, { immediate: true });

// 计划有调整：记下上次看到的卡，运营加卡、移卡、挪天后提示一次
const sigKey = computed(() => h.value?.plan && accountScope.value ? `plan:${accountScope.value.roleId}:${h.value.week.monday}` : "");
const changed = ref("");
let curSig: Record<number, number> = {};
watch(items, () => {
  if (!sigKey.value) return;
  curSig = Object.fromEntries(items.value.map((it) => [it.id, it.day]));
  let old: Record<number, number> | null = null;
  try { old = JSON.parse(readAccountValue(accountScope.value!.account, sigKey.value) ?? "null"); } catch { /* 存不了就不提示 */ }
  if (!old) { saveSig(); return; }
  const add = items.value.filter((it) => !(it.id in old!)).length, gone = Object.keys(old).filter((id) => !(id in curSig)).length;
  const moved = items.value.filter((it) => it.id in old! && old![it.id] !== it.day).length;
  const bits = [add && `新增 ${add} 家`, gone && `移出 ${gone} 家`, moved && `${moved} 家换了日子`].filter(Boolean);
  changed.value = bits.length ? `：${bits.join("、")}` : "";
}, { immediate: true });
function saveSig() {
  const scope = accountScope.value;
  if (scope && sigKey.value) writeAccountValue(scope.account, sigKey.value, JSON.stringify(curSig));
}
const ackChange = () => { saveSig(); changed.value = ""; };

const navUrl = (it: PlanItem) => `https://uri.amap.com/navigation?to=${it.store.lng},${it.store.lat},${encodeURIComponent(it.store.name)}&mode=car&callnative=1`;
// 手机地图模式的浮卡：在选中这站所在那天里按站序前后切
const stepList = computed(() => (selected.value ? dayItems(selected.value.disp) : []));
const stepIdx = computed(() => stepList.value.findIndex((it) => it.store.code === S.sel));
const stopDays = computed(() => [0, 1, 2, 3, 4, 5, 6].filter((d) => dayItems(d).length));
const dayPill = computed(() => {
  if (S.day == null) return `全周 ${items.value.length} 站`;
  return `${S.day === h.value?.week.today ? "今天" : `周${DAYN[S.day]}`} ${dayItems(S.day).length} 站`;
});
const nextOf = (d: number) => dayItems(d).find((it) => !it.done && it.store.status !== "下线") ?? null;
const afterNext = (d: number) => { const xs = dayItems(d), n = nextOf(d); return n ? xs.slice(xs.indexOf(n) + 1).filter((it) => !it.done).slice(0, 4) : []; };
const firstOf = (d: number) => { const xs = dayItems(d); return (xs.find((it) => !it.done) ?? xs[0])?.store.code ?? null; };
function focusSel() { const it = selected.value; if (it) fit([[it.store.lng, it.store.lat]], 15); }
// 从门店页点小地图过来：直接对准那一站
if (phone.value && S.mapMode && selected.value) focusSel();
function openMap() {
  const d = S.day ?? h.value?.week.today ?? 0;
  if (!selected.value || (S.day != null && selected.value.disp !== S.day)) S.sel = firstOf(d);
  S.mapMode = true;
}
function step(k: number) { const it = stepList.value[stepIdx.value + k]; if (it) { S.sel = it.store.code; focusSel(); } }
function nextDay() {
  const ds = stopDays.value; if (!ds.length) return;
  const i = S.day == null ? -1 : ds.indexOf(S.day);
  const d = ds[(i + 1) % ds.length] ?? ds[0]!;
  S.day = d; S.sel = firstOf(d);
}
</script>

<style scoped>
.sales-progress > div:first-child { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
.sales-progress-track { height: 6px; border-radius: 3px; background: var(--act); overflow: hidden; }
.sales-progress-track i { display: block; height: 100%; background: var(--blue); }
.sales-week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; }
.sales-week button { min-width: 0; min-height: 52px; border: 1px solid var(--ln); border-radius: 8px; background: var(--surface); padding: 6px 0; font-size: 13px; line-height: 18px; color: var(--ink-2); display: flex; flex-direction: column; align-items: center; }
.sales-week b { color: var(--ink); font-weight: 600; }
.sales-week button.today, .sales-week button.on { background: var(--blue-bg); }
.sales-week button.on { border-color: var(--blue-ln); }
.sales-week-all { margin-top: -12px; display: flex; justify-content: flex-end; gap: 8px; }
.sales-day-heading { flex-wrap: wrap; gap: 6px; }
.sales-day-heading b { font-size: 16px; }
.sales-route-card { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; column-gap: 12px; padding: 12px; margin-bottom: 8px; }
.sales-route-card:last-child { margin-bottom: 0; }
.sales-stop { padding-top: 2px; font-size: 13px; color: var(--ink-2); }
.sales-route-info { min-width: 0; }
.sales-route-title { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.sales-route-title b { font-weight: 600; overflow-wrap: anywhere; }
.sales-route-info p { margin: 4px 0 0; font-size: 14px; }
.sales-done .sales-route-title b, .sales-done p { color: var(--ink-2); }
.sales-done .cc-tag.red { color: var(--ink-2); background: transparent; padding: 0; }
.sales-route-status { display: flex; align-items: flex-end; flex-direction: column; gap: 6px; font-size: 13px; color: var(--ink-2); }
.sales-map-legend { position: fixed; left: calc(var(--nav-w) + var(--side-w) + 16px); top: 16px; z-index: 1050; max-width: calc(100vw - var(--nav-w) - var(--side-w) - 32px); }
.sales-dot-done { background: var(--ink-2); }
.sales-map-card { position: fixed; z-index: 1050; right: 24px; bottom: 24px; width: min(400px, calc(100vw - var(--nav-w) - var(--side-w) - 48px)); max-height: calc(100vh - 104px); max-height: calc(100dvh - 104px); overflow-y: auto; padding: 24px; border-radius: 12px; }
.sales-preview-meta { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 13px; color: var(--ink-2); }
.sales-preview-distance { margin-left: auto; }
.sales-preview-meta .cc-ibtn { margin-left: auto; }
.sales-map-card h2 { margin: 12px 0 4px; font-size: 24px; line-height: 32px; overflow-wrap: anywhere; }
.sales-map-card h2 a { cursor: pointer; }
.sales-map-card p { margin: 0; }
.sales-preview-todo { border-top: 1px solid var(--ln); padding-top: 12px; margin: 16px 0; }
.sales-preview-todo p { margin-top: 4px; }
.sales-preview-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 8px; }
.sales-preview-actions .cc-btn { height: 40px; padding: 0 8px; white-space: normal; }
@media (min-width: 768px) and (max-width: 999px) { .sales-map-card { padding: 16px; } .sales-preview-actions { grid-template-columns: 1fr; } }
@media (max-width: 767px) { .sales-route-card { column-gap: 8px; } .sales-day-heading b { font-size: 15px; } }
/* 手机 */
.sr-top { display: flex; align-items: center; gap: 8px; }
.sr-top b { font-size: 24px; line-height: 30px; letter-spacing: -.01em; }
.sr-wk { font-size: 13px; color: var(--ink-2); font-variant-numeric: tabular-nums; }
.sr-add { width: 44px; padding: 0; border-radius: 22px; }
.sr-day { display: flex; flex-direction: column; gap: 12px; }
.sr-sbox { border-radius: 22px; }
.sr-fsign { position: fixed; z-index: 1050; left: 10px; right: 10px; bottom: calc(var(--tab-h) + 10px + env(safe-area-inset-bottom)); box-shadow: 0 6px 24px rgba(0,0,0,.28); }
.sr-top .sp { flex: 1; }
.sr-search { display: flex; gap: 8px; margin-top: -4px; }
.sr-sbox { flex: 1; min-width: 0; height: 44px; font: inherit; font-size: 15px; color: var(--ink-3); cursor: pointer; text-align: left; }
.sr-search .cc-btn { height: 44px; flex: none; }
.sr-acts { grid-column: 2 / -1; display: grid; grid-template-columns: 1fr 1.4fr; gap: 8px; margin-top: 10px; }
.sr-acts .cc-btn { height: 40px; text-decoration: none; }
.sr-mtop { position: fixed; z-index: 1050; top: calc(12px + env(safe-area-inset-top)); left: 12px; right: 12px; display: flex; gap: 8px; align-items: center; pointer-events: none; }
.sr-mtop .sp { flex: 1; }
.sr-pill { pointer-events: auto; height: 40px; padding: 0 14px; border: 0; border-radius: 20px; background: var(--surface); color: var(--ink); box-shadow: 0 1px 6px rgba(0,0,0,.18); display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 14px; font-weight: 500; cursor: pointer; }
.sr-fcard { position: fixed; z-index: 1050; left: 12px; right: 12px; bottom: calc(var(--tab-h) + 12px + env(safe-area-inset-bottom)); background: var(--surface); border-radius: 14px; box-shadow: 0 4px 22px rgba(0,0,0,.18); padding: 12px 14px 14px; }
.sr-fc-top { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--ink-2); }
.sr-fc-top .sp { flex: 1; }
.sr-fcard h3 { margin: 4px 0 2px; font-size: 18px; line-height: 26px; }
.sr-fcard h3 button { border: 0; background: none; padding: 0; font: inherit; color: var(--ink); display: inline-flex; align-items: center; gap: 2px; text-align: left; cursor: pointer; }
.sr-fcard p { margin: 0 0 6px; font-size: 14px; }
.sr-fc-acts { display: grid; grid-template-columns: 1fr 1.4fr; gap: 8px; margin-top: 12px; }
.sr-fc-acts .cc-btn { height: 44px; text-decoration: none; }
.sr-maphint { position: fixed; z-index: 1050; left: 50%; transform: translateX(-50%); bottom: calc(var(--tab-h) + 16px + env(safe-area-inset-bottom)); background: var(--surface); border-radius: 18px; padding: 8px 14px; font-size: 13px; color: var(--ink-2); box-shadow: 0 1px 6px rgba(0,0,0,.14); white-space: nowrap; }
.sr-flip { transform: scaleX(-1); }
</style>
