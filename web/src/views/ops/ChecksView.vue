<template>
  <div class="cc-page checks-page" :class="{ 'has-detail': !!cur }"><div class="cc-in">
    <div class="cc-hd"><h1 class="cc-h1"><span class="ib" v-html="ic('clipboardCheck', 24)" />打卡复核</h1></div>
  <div v-if="err" class="cc-empty">{{ err }}</div>
  <div v-else-if="!data" class="cc-empty">正在加载…</div>
  <div v-else class="checks-content">
    <div class="cc-stats">
      <div class="cc-stat"><div class="k"><span v-if="pending.length" class="cc-dot org" />待复核</div><div class="v">{{ pending.length }}</div><div class="d">{{ oldest ? `最早 ${hm(oldest.serverTime)}` : "没有积压" }}</div></div>
      <div class="cc-stat"><div class="k">本周打卡</div><div class="v">{{ week.length }}</div><div class="d">计划内 {{ week.filter((x) => x.inPlan).length }}  计划外 {{ week.filter((x) => !x.inPlan).length }}</div></div>
      <div class="cc-stat"><div class="k">有效拜访</div><div class="v">{{ weekValid.length }}</div><div class="d">驳回 {{ week.length - weekValid.length }}</div></div>
      <div class="cc-stat"><div class="k">清单完整度</div><div class="v">{{ pct(weekFull) }}</div><div class="d">有效拜访的平均</div></div>
      <div class="cc-stat"><div class="k">录音</div><div class="v">{{ data.recordingsThisWeek }}</div><div class="d">本周</div></div>
    </div>
    <div v-if="monthly.length" class="cc-sub monthly-summary">
      {{ +data.month.slice(5) }} 月按人 <span v-for="m in monthly" :key="m.name">{{ m.name }} 打卡 {{ m.n }} 待复核率 {{ pct(m.flagged / m.n) }} 驳回 {{ m.rej }}</span>
    </div>
    <div class="checks-list">
      <div class="cc-sechd"><span class="cc-seg sm">
        <button :class="{ on: f === 'all' }" @click="f = 'all'">全部 {{ data.rows.length }}</button>
        <button :class="{ on: f === 'pend' }" @click="f = 'pend'">待复核 {{ pending.length }}</button>
        <button :class="{ on: f === 'rej' }" @click="f = 'rej'">已驳回 {{ data.rows.filter((x) => x.review === "驳回").length }}</button>
        <button v-for="p in people" :key="p.code" :class="{ on: f === p.code }" @click="f = p.code">{{ p.name }} {{ data.rows.filter((x) => x.salesperson.code === p.code).length }}</button>
      </span></div>
      <div class="checks-table-scroll"><table class="cc-tb checks-table">
        <thead><tr><th class="c-t">时间</th><th class="c-who">销售</th><th>门店</th><th class="c-res">拜访结果</th><th class="c-rv">复核</th><th class="r c-km">距离</th><th class="r c-fl">清单</th><th class="c-act" /></tr></thead>
        <tbody>
          <tr v-for="c in rows" :key="c.code" class="click" :class="{ on: sel === c.code }" @click="open(c.code)">
            <td class="nw">{{ hm(c.serverTime) }}</td>
            <td class="nw">{{ c.salesperson.name }}</td>
            <td><div class="b">{{ c.store.name }}</div><div class="s2">{{ c.store.district ?? "" }}{{ c.inPlan ? "" : "  计划外" }}</div></td>
            <td>{{ resultText(c) }}</td>
            <td class="nw"><template v-if="c.review === '待复核'"><span v-for="flag in c.flags" :key="flag" class="cc-tag org">{{ flag }}</span><span v-if="!c.flags.length" class="cc-tag org">待复核</span></template><span v-else class="cc-mut">{{ stShort(c) }}</span></td>
            <td class="r">{{ c.lat != null && c.distanceM != null ? km(c.distanceM) : "无定位" }}</td>
            <td class="r">{{ Object.keys(c.answers ?? {}).length ? pct(fullness(c.answers)) : "—" }}</td>
            <td class="nw checks-actions" @click.stop>
              <template v-if="c.review === '待复核'"><button class="cc-btn sm" :disabled="busy" @click="pass(c)">通过</button> <button class="cc-btn sm" @click="open(c.code, true)">驳回</button></template>
            </td>
          </tr>
          <tr v-if="!rows.length"><td colspan="8" class="cc-empty">{{ f === "pend" ? "待复核的打卡都处理完了" : f === "rej" ? "这段时间没有驳回的打卡" : "这段时间还没有打卡" }}</td></tr>
        </tbody>
      </table></div>
    </div>
  </div>

  </div></div>

  <aside v-if="cur" class="cc-drawer checks-drawer" aria-label="打卡详情">
    <div class="bd">
    <div class="checks-detail-heading">
      <div><h2 class="cc-h2">{{ cur.store.name }}</h2><div class="cc-sub">{{ cur.salesperson.name }}  {{ hm(cur.serverTime) }}{{ cur.inPlan ? "" : "  计划外" }}</div></div>
      <button class="cc-ibtn" title="关闭" aria-label="关闭详情" @click="close" v-html="ic('x')" />
    </div>
      <div v-if="cur.flags.length" class="cc-warn">
        <div v-for="flag in cur.flags" :key="flag" class="checks-warning"><span class="cc-tag org">{{ flag }}</span><p>{{ whyOf(flag) }}</p></div>
      </div>
      <div class="checks-media">
        <MapView v-if="cur.lat != null && cur.lng != null && cur.store.lng != null" class="checks-media-cell" still :zoom-control="false" :max-zoom="17" :padding="[24, 24, 24, 24]"
          :fit-key="cur.code" :fit-to="[[cur.store.lng, cur.store.lat!], [cur.lng, cur.lat]]" :circles="miniCircles" :pins="miniPins" :dots="miniDots" />
        <div v-else class="checks-media-cell checks-placeholder">{{ cur.lat == null ? "没有定位" : "门店没有坐标" }}</div>
        <MediaPreview v-if="cur.photos.length" :key="cur.photos[0]!.id" class="checks-media-cell checks-photo-cell" kind="photo"
          :id="cur.photos[0]!.id" :expired="cur.photos[0]!.expired" :title="photoTip(cur.photos[0]!)" />
        <div v-else class="checks-media-cell checks-placeholder">没有门头照</div>
      </div>
      <div class="checks-detail-section"><h3 class="cc-h2">打卡</h3><div class="cc-kv al">
        <span>距门店</span><span>{{ cur.lat != null && cur.distanceM != null ? km(cur.distanceM) : "—" }}</span>
        <span>定位精度</span><span>{{ cur.lat != null && cur.accuracyM != null ? `±${Math.round(cur.accuracyM)} m` : "无定位" }}</span>
        <span>拜访结果</span><span>{{ resultText(cur) }}{{ cur.gapReason ? `  保供预警原因：${cur.gapReason}` : "" }}{{ cur.promisedDate ? `  约 ${cur.promisedDate}` : "" }}</span>
        <template v-if="cur.note"><span>备注</span><span>{{ cur.note }}</span></template>
        <span>门头照</span><span>{{ cur.photos.length ? photoTip(cur.photos[0]!) : "没有" }}</span>
        <span>录音</span><span>{{ cur.recordings.n ? `${cur.recordings.n} 段` : "无" }}<span v-if="cur.recordings.n" class="sub">{{ mmss(cur.recordings.seconds) }}</span>
          <template v-for="r in cur.recordings.list ?? []" :key="r.clientId"><MediaPreview v-if="r.playable" kind="recording" :id="r.clientId" class="checks-audio" /></template></span>
        <template v-if="cur.mergedInto"><span>同日</span><span>已再打卡，以 {{ hm(cur.mergedInto.serverTime).split(" ")[1] }} 为准</span></template>
      </div></div>
      <div v-if="qa.length" class="checks-detail-section"><div class="cc-sechd"><h3 class="cc-h2">拜访清单</h3><span class="sp" /><span class="cc-sub">完整度 {{ pct(fullness(cur.answers)) }}</span></div><div class="cc-kv al">
        <template v-for="x in qa" :key="x.n"><span>{{ x.n }}</span><span>{{ x.v }}</span></template>
      </div></div>
      <div><button class="cc-btn" @click="router.push(`/ops/store/${cur.store.code}`)">在地图上看门店详情</button></div>
    </div>
    <div class="ft">
      <template v-if="cur.review === '待复核'">
        <template v-if="rejecting">
          <span class="cc-sub">驳回原因</span>
          <button v-for="r in REJECT_REASON" :key="r" class="cc-btn sm" :disabled="busy" @click="reject(cur, r)">{{ r }}</button>
          <button class="cc-btn sm txt" @click="rejecting = false">取消</button>
        </template>
        <template v-else>
          <button class="cc-btn" @click="rejecting = true">驳回</button><span class="sp" />
          <span class="cc-sub">{{ daysLeft(cur) }} 天内没审自动通过</span>
          <button class="cc-btn pri" :disabled="busy" @click="pass(cur)">通过</button>
        </template>
      </template>
      <template v-else-if="cur.review === '驳回'">
        <span class="cc-sub">驳回原因：{{ cur.rejectReason }}</span><span class="sp" />
        <button class="cc-btn" :disabled="busy" @click="unreject(cur)">撤销驳回</button>
      </template>
      <template v-else>
        <span class="cc-sub">{{ { 超时自动通过: `待复核超过 ${rules!.autoDays} 天，已自动通过`, 通过: "已复核通过" }[cur.review] ?? "正常打卡，无需复核" }}</span><span class="sp" />
        <button v-if="cur.addable" class="cc-btn" :disabled="busy" @click="addPlan(cur)">审核通过并补入本周计划</button>
      </template>
    </div>
  </aside>
</template>

<script setup lang="ts">
import MediaPreview from "@/components/MediaPreview.vue";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api } from "@/api/client";
import MapView from "@/components/MapView.vue";
import type { MapCircle, MapDot, MapPin } from "@/map";
import { city, opsBadges } from "@/session";
import { esc, hm, ic, km, mmss, pct, showToast } from "@/ui";
import { FORM_FIELDS, REJECT_REASON, RESULTS, type ResultKey, filled, fullness, showVal } from "@shared/visit";

type Rules = { radius: number; accMax: number; tripKm: number; tripKmh: number; photoMin: number; autoDays: number };
type Row = {
  code: string; serverTime: string; deviceTime: string; inPlan: boolean; addable: boolean;
  salesperson: { code: string; name: string; color: string | null; avatarChar: string | null };
  store: { code: string; name: string; lng: number | null; lat: number | null; status: string; offlineReason: string | null; district: string | null };
  lng: number | null; lat: number | null; accuracyM: number | null; distanceM: number | null;
  result: string | null; gapReason: string | null; promisedDate: string | null; note: string | null; answers: Record<string, unknown>;
  review: string; flags: string[]; rejectReason: string | null; autoPassAt: string | null;
  mergedInto: { code: string; serverTime: string } | null;
  photos: { id: number; takenAt: string | null; source: string | null; expired: boolean }[];
  recordings: { n: number; seconds: number; list?: { clientId: string; startedAt: string; durationS: number | null; playable: boolean }[] };
};
type Data = { rules: Rules; weekMonday: string; month: string; recordingsThisWeek: number; rows: Row[] };

// Leaflet uses a canvas renderer; resolve shared CSS tokens to actual colors.
const ccColor = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const route = useRoute(), router = useRouter();
const data = ref<Data | null>(null), err = ref(""), busy = ref(false);
const f = ref("all"), sel = ref<string | null>(null), rejecting = ref(false);
const rules = computed(() => data.value?.rules ?? null);

async function load() {
  data.value = await api.get<Data>("/ops/checkins", { city: city.value!.code });
  opsBadges.checks = pending.value.length;
}
onMounted(async () => {
  try {
    await load();
    // 从今日待办点进来打开指定那条，否则先打开最早一条待复核
    sel.value = (route.query.code as string | undefined) ?? [...pending.value].sort((a, b) => a.serverTime.localeCompare(b.serverTime))[0]?.code ?? null;
  } catch (e) { err.value = (e as Error).message; }
});

const pending = computed(() => data.value?.rows.filter((x) => x.review === "待复核") ?? []);
const oldest = computed(() => [...pending.value].sort((a, b) => a.serverTime.localeCompare(b.serverTime))[0] ?? null);
const week = computed(() => data.value!.rows.filter((x) => x.serverTime >= new Date(`${data.value!.weekMonday}T00:00:00+08:00`).toISOString()));
const weekValid = computed(() => week.value.filter((x) => x.review !== "驳回"));
const weekFull = computed(() => weekValid.value.length ? weekValid.value.reduce((t, x) => t + fullness(x.answers), 0) / weekValid.value.length : null);
const people = computed(() => [...new Map(data.value!.rows.map((x) => [x.salesperson.code, x.salesperson])).values()]);
const monthOf = (t: string) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
// 按人按月：打卡数、待复核率（进过待复核的占比）、驳回数
const monthly = computed(() => people.value.map((p) => {
  const xs = data.value!.rows.filter((x) => x.salesperson.code === p.code && monthOf(x.serverTime) === data.value!.month);
  return { name: p.name, n: xs.length, flagged: xs.filter((x) => x.flags.length).length, rej: xs.filter((x) => x.review === "驳回").length };
}).filter((m) => m.n));
const rows = computed(() => data.value!.rows.filter((x) =>
  f.value === "all" ? true : f.value === "pend" ? x.review === "待复核" : f.value === "rej" ? x.review === "驳回" : x.salesperson.code === f.value));
const cur = computed(() => data.value?.rows.find((x) => x.code === sel.value) ?? null);

// 门头照来源：现场取景的拍摄时间可信；系统相机 / 相册的读 EXIF，读不到会标“照片时间不符”
const photoTip = (p: Row["photos"][number]) => `${p.source === "picker" ? "系统相机或相册" : "现场取景"}  ${p.takenAt ? `${hm(p.takenAt)} 拍` : "读不到拍摄时间"}`;
const resultText = (c: Row) => c.result ? (RESULTS[c.result as ResultKey] ?? c.result).replaceAll(" · ", " ") : "—";
const stShort = (c: Row) => c.review === "驳回" ? "已驳回" : c.review === "待复核" ? `待复核  ${c.flags.join("、")}` : c.review === "无需" ? "有效" : c.review === "通过" ? "复核通过" : c.review;
const daysLeft = (c: Row) => Math.max(1, Math.ceil((new Date(c.autoPassAt!).getTime() - Date.now()) / 864e5));
function whyOf(flag: string) {
  const c = cur.value!, r = rules.value!;
  return {
    距离异常: `打卡点离门店 ${km(c.distanceM ?? 0)}，超过 ${r.radius} 米`, 定位不准: `定位精度 ±${Math.round(c.accuracyM ?? 0)} 米，超过 ${r.accMax} 米`, 无定位: "没有定位",
    行程异常: `和上一次打卡相距超过 ${r.tripKm} 公里、折算时速超过 ${r.tripKmh} 公里`, 照片时间不符: `门头照和打卡时间相差超过 ${r.photoMin} 分钟`, 补传过晚: "离线打卡补传得太晚",
    设备时间超前: "打卡时间比服务器快得太多", 拍摄时间异常: "拍摄时间比服务器快得太多，或比打卡时间早得太多",
  }[flag] ?? flag;
}
const qa = computed(() => FORM_FIELDS.filter((x) => filled(cur.value!.answers?.[x.id])).map((x) => ({ n: x.n, v: showVal(cur.value!.answers[x.id]) })));

// 抽屉小地图：门店、判定圈（虚线）、打卡点和精度圈（异常用橙色）
const miniCircles = computed<MapCircle[]>(() => {
  const c = cur.value!;
  return [
    { lng: c.store.lng!, lat: c.store.lat!, radiusM: rules.value!.radius, color: ccColor("--pri"), dash: "4 3", fillOpacity: 0.05 },
    { lng: c.lng!, lat: c.lat!, radiusM: c.accuracyM ?? 0, color: c.flags.length ? ccColor("--t-org") : ccColor("--ink-2"), fillOpacity: 0.08 },
  ];
});
const miniPins = computed<MapPin[]>(() => [{ id: "store", lng: cur.value!.store.lng!, lat: cur.value!.store.lat!, text: "店", color: ccColor("--pri") }]);
const miniDots = computed<MapDot[]>(() => [{ id: "me", lng: cur.value!.lng!, lat: cur.value!.lat!, radius: 5, color: ccColor("--bg"), weight: 2, fillColor: ccColor("--pri"), fillOpacity: 1 }]);

function open(code: string, reject = false) { sel.value = code; rejecting.value = reject; }
function close() { sel.value = null; rejecting.value = false; }
function nextPending(after: string) {
  const xs = [...pending.value].filter((x) => x.code !== after).sort((a, b) => a.serverTime.localeCompare(b.serverTime));
  return xs[0]?.code ?? after;
}
async function act(c: Row, path: string, body: unknown, msg: string | ((r: { reopened?: boolean }) => string), undo?: () => void) {
  busy.value = true;
  try {
    const r = await api.post<{ reopened?: boolean }>(`/ops/checkins/${c.code}/${path}`, body);
    rejecting.value = false;
    await load();
    showToast(typeof msg === "string" ? msg : msg(r), undo);
    return true;
  } catch (e) { showToast(esc((e as Error).message)); return false; } finally { busy.value = false; }
}
async function pass(c: Row) {
  const next = sel.value === c.code ? nextPending(c.code) : null, nx = next && next !== c.code ? data.value!.rows.find((x) => x.code === next) : null;
  const ok = await act(c, "review", { action: "pass" }, `已通过「${esc(c.store.name)}」${nx ? `，已切到下一条待复核：${esc(nx.store.name)}` : sel.value === c.code ? "，没有更多待复核" : ""}`, () => void unpass(c));
  if (ok && nx) sel.value = next;
}
const unpass = (c: Row) => act(c, "unpass", {}, `已撤销通过，「${esc(c.store.name)}」回到待复核`);
const unreject = (c: Row) => act(c, "unreject", {}, "已撤销驳回，回到待复核");
const reject = (c: Row, reason: string) => act(c, "review", { action: "reject", reason },
  (r) => `已驳回：${esc(reason)}。这次打卡作废、冷却撤销，计划卡回到待拜访。${r.reopened ? `「${esc(c.store.name)}」已回到在营。` : ""}`,
  () => void unreject(c));
const addPlan = (c: Row) => act(c, "add-to-plan", {}, `已补入本周计划，「${esc(c.store.name)}」计入完成数`, () => void act(c, "remove-from-plan", {}, "已撤销补入，回到计划外"));
</script>

<style scoped>
.checks-page { flex: 1; min-height: 0; overflow-y: auto; }
.checks-page.has-detail { margin-right: 360px; padding-left: 32px; padding-right: 32px; }
.checks-content { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.checks-content .cc-stats { grid-template-columns: repeat(5, minmax(0, 1fr)); }
.checks-content .cc-stat { padding: 14px 16px; }
.monthly-summary { display: flex; flex-wrap: wrap; gap: 4px 12px; }
.checks-table-scroll { overflow-x: auto; }
.checks-table { min-width: 760px; }
.checks-table th, .checks-table td { padding-left: 8px; }
.checks-table .c-t { width: 86px; }
.checks-table .c-who { width: 60px; }
.checks-table .c-res { width: 100px; }
.checks-table .c-rv { width: 104px; }
.checks-table .c-km { width: 62px; }
.checks-table .c-fl { width: 48px; }
.checks-table .c-act { width: 108px; }
.checks-table td:first-child { color: var(--ink-2); }
.checks-table td:nth-child(5) .cc-tag + .cc-tag { margin-top: 4px; }
.checks-table tr.on { box-shadow: inset 0 1px var(--blue-ln), inset 0 -1px var(--blue-ln); }
.checks-detail-heading { display: flex; justify-content: space-between; gap: 12px; }
.checks-detail-heading .cc-h2 { font-size: 20px; line-height: 28px; }
.checks-warning + .checks-warning { margin-top: 12px; }
.checks-warning p { margin: 6px 0 0; }
.checks-media { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.checks-media-cell { width: 100%; height: 150px; border-radius: 8px; overflow: hidden; }
.checks-placeholder { display: grid; place-items: center; background: var(--sel); color: var(--ink-2); text-align: center; font-size: 13px; padding: 8px; }
.checks-photo-cell :deep(img) { width: 100%; height: 100%; object-fit: cover; }
.checks-detail-section > .cc-h2 { margin-bottom: 8px; }
.checks-drawer .cc-kv > span { min-width: 0; overflow-wrap: anywhere; }
.checks-audio { width: 100%; height: 32px; margin-top: 4px; }
.checks-drawer .ft { flex-wrap: wrap; gap: 8px; flex: none; }
.checks-drawer .ft .sp { flex: 1; }
.checks-drawer .ft .cc-sub { font-size: 12px; }
@media (max-width: 1199px) {
  .checks-page { padding: 32px 24px 48px; }
  .checks-content .cc-stats { grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); }
}
</style>
