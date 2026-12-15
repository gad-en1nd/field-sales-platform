<template>
  <div class="cc-side sales-store" :class="{ 'ss-ph': phone }">
    <div v-if="phone" class="ss-hd">
      <button class="cc-btn txt sales-back" @click="back"><span v-html="ic('arrowLeft')" />{{ backTxt.replace("返回", "") }}</button>
      <span class="sp" />
      <template v-if="s?.canCheckin">
        <button v-if="recHere" class="cc-btn ss-rec" @click="stopRec"><span class="rdot" />停止 {{ mmss(rec.active!.sec) }}</button>
        <button v-else class="cc-ibtn ss-mic" :disabled="!!rec.active || rec.starting" :aria-label="rec.starting ? '正在打开麦克风' : '开始录音'" :title="rec.starting ? '正在打开麦克风…' : '开始录音'" @click="startRec(s.code, s.name)" v-html="ic('mic')" />
      </template>
    </div>
    <button v-else class="cc-btn txt sales-back" @click="back">
      <span v-html="ic('arrowLeft')" />
      {{ backTxt }}
    </button>
    <div v-if="err" class="cc-empty">{{ err }}</div>
    <div v-else-if="!s" class="cc-empty">正在加载…</div>
    <!-- 手机：店名、导航、到店打卡都在站牌上；下面一句“为什么去”，其余是细线行和折叠 -->
    <template v-else-if="phone">
      <section class="ph-sign">
        <div class="eb">{{ [item ? `${posOf(item).d === S.home?.week.today ? "今天" : `周${DAYN[posOf(item).d]}`}第 ${posOf(item).n} 站` : "计划外", dshort(s.district?.name)].filter(Boolean).join(" · ") }}</div>
        <div class="top"><span class="nm">{{ s.name }}</span><a class="go" :href="navUrl" target="_blank" rel="noopener" aria-label="导航" v-html="ic('arrowUpRight')" /></div>
        <div class="bot">
          <i v-if="item" class="ph-bul" :class="{ rd: item.lane === '1' }">{{ posOf(item).n }}</i>
          <span class="sub">{{ s.tags.warn || item?.lane === "1" ? "保供预警" : item ? LANE[item.lane]?.s ?? "" : s.status !== "在营" ? s.status : "" }}</span>
          <span class="sp" />
          <button class="cta" :disabled="!s.canCheckin" @click="S.sheet = { kind: 'checkin', store: s.code }">{{ today ? "再打一次卡" : "到店打卡" }}</button>
        </div>
      </section>
      <div v-if="offline" class="cc-warn">连不上服务器：只显示计划里的信息。现在打卡会先存在手机里，联网后自动上传</div>
      <div v-if="!s.canCheckin || today" class="cc-sub">
        <template v-if="!s.canCheckin">属于 {{ dshort(s.district?.name) || "别的区县" }}，由 {{ s.owner?.name ?? "（未分配）" }} 负责；排进自己的计划后才能打卡</template>
        <template v-else-if="today">今天已打卡 {{ hhmm(today.deviceTime) }}{{ today.reviewStatus === "待复核" ? "，待复核" : "" }}；再打会合并为一次拜访，以最后一次为准</template>
      </div>
      <p class="ph-lead">{{ item ? nodot(item.reason) || (item.salesEdit === "添加" ? "自己加的" : "运营手动添加") : `不在本周计划${s.scale === "全国连锁" ? "：全国连锁，排除出拓新" : ""}` }}</p>
      <button v-if="canPlan" class="cc-btn wide" :disabled="planning" @click="addToday"><span v-html="ic('calendar', 16)" />排进今天的计划</button>
      <div class="ph-rows">
        <div class="ph-row"><div class="t kv"><b>{{ s.ledger ? `${s.ledger.last ?? "—"} · 月均用奶 ${s.ledger.box.toFixed(1)} 箱` : s.coop === "past_coop" ? "曾经合作，近期没有订货" : "未合作" }}</b><span>最近订货</span></div></div>
        <div class="ph-row"><div class="t kv"><b>{{ s.visits[0] ? `${hm(s.visits[0].deviceTime)} ${s.visits[0].result ? (RESULTS[s.visits[0].result as ResultKey] ?? s.visits[0].result).replaceAll(" · ", "，") : ""}${s.visits[0].note ? `：${s.visits[0].note}` : ""}` : "还没有打卡记录" }}</b><span>上次拜访{{ s.visits[0] ? ` · ${s.visits[0].salesperson ?? ""}` : "" }}</span></div></div>
        <a class="ph-row" :href="navUrl" target="_blank" rel="noopener"><div class="t kv"><b>{{ s.address || "—" }}</b><span>地址{{ s.snapshot?.hours ? ` · ${s.snapshot.hours}` : "" }}</span></div><span class="chev" v-html="ic('chevronRight', 16)" /></a>
        <div class="ph-row"><div class="t kv"><b><StorePhone :key="s.code" :code="s.code" :masked="s.snapshot?.tel" /></b><span>电话</span></div></div>
        <button v-if="item" class="ph-row" @click="toMap"><div class="t"><b>在路线地图上看</b></div><span class="chev" v-html="ic('chevronRight', 16)" /></button>
      </div>
      <div class="ss-folds">
        <details>
          <summary>做什么、带什么<span v-html="ic('chevronDown', 16)" /></summary>
          <div class="cc-kv"><span>做什么</span><span>{{ todo.act }}</span><span>带什么</span><span>{{ todo.bring }}</span></div>
        </details>
        <details v-if="s.ledger?.mix">
          <summary>采购金额<span v-html="ic('chevronDown', 16)" /></summary>
          <div class="cc-kv"><span>奶制品</span><span>{{ yuan(s.ledger.mix.milk) }}</span><span>咖啡</span><span>{{ yuan(s.ledger.mix.coffee) }}</span><span>辅料</span><span>{{ yuan(s.ledger.mix.aux) }}</span><span>其他</span><span>{{ yuan(s.ledger.mix.other) }}</span></div>
        </details>
        <details v-if="s.canCheckin">
          <summary>门店档案<span class="cc-sub">{{ prof.rows.length ? `${prof.rows.length} 项` : "还没人填" }}</span><span v-html="ic('chevronDown', 16)" /></summary>
          <div v-if="prof.rows.length" class="cc-kv"><template v-for="[k, v] in prof.rows" :key="k"><span>{{ k }}</span><span>{{ v }}</span></template></div>
          <div v-else class="cc-sub">打卡时在拜访清单里填，下次自动带出</div>
        </details>
        <details v-if="s.canCheckin">
          <summary>跑店录音<span class="cc-sub">今天 {{ recs.length }} 段</span><span v-html="ic('chevronDown', 16)" /></summary>
          <div v-if="!recs.length" class="cc-sub">今天还没有录音，点右上角的话筒开始</div>
          <div v-for="(r, i) in recs" :key="r.clientId" class="sales-recording">
            <span>第 {{ i + 1 }} 段 {{ hhmm(r.startedAt) }} 开始 {{ r.status === "录制中" ? (rec.active?.clientId === r.clientId ? "录制中" : "没有录上") : mmss(r.durationS ?? 0) }}</span>
            <span class="cc-sub">{{ recState(r) }}{{ r.interrupted ? " 中断" : "" }}</span>
            <MediaPreview v-if="r.status === '已上传'" kind="recording" :id="r.clientId" />
          </div>
          <div v-if="!rec.awake" class="cc-sub">这台手机拿不到常亮，录音时别锁屏</div>
        </details>
        <details v-if="s.visits.length > 1">
          <summary>打卡记录<span class="cc-sub">{{ s.visits.length }} 次</span><span v-html="ic('chevronDown', 16)" /></summary>
          <ul class="sales-history">
            <li v-for="v in s.visits" :key="v.code">
              <div class="sales-history-meta cc-sub"><span>{{ hm(v.deviceTime) }} {{ v.salesperson }}</span><span v-if="v.reviewStatus !== '无需'" :class="{ 'ss-bad': v.reviewStatus === '驳回' }">{{ v.reviewStatus }}</span></div>
              <div>{{ v.result ? (RESULTS[v.result as ResultKey] ?? v.result).replaceAll(' · ', '，') : "—" }}{{ v.note ? `：${v.note}` : "" }}</div>
            </li>
          </ul>
        </details>
      </div>
    </template>
    <template v-else>
      <header>
        <h1>{{ s.name }}</h1>
        <div class="cc-tags">
          <span v-if="s.bizType" class="cc-tag">{{ s.bizType === "coffee" ? "咖啡馆" : BIZ_LABEL[s.bizType] ?? s.bizType }}</span>
          <span v-if="s.scale" class="cc-tag">{{ s.scale }}</span>
          <span v-if="s.coop" class="cc-tag" :class="isCust ? 'grn' : s.coop === 'coop_brand' ? 'blue' : 'gry'">{{ (COOP_LABEL[s.coop] ?? s.coop).replaceAll('·', ' ') }}</span>
          <span v-if="s.tags.warn" class="cc-tag red">保供预警</span>
          <span v-if="s.tags.drop" class="cc-tag blue">用量下滑</span>
          <span v-if="s.snapshot?.paused" class="cc-tag org">高德标暂停营业</span>
          <span v-if="s.source === 'sales_report'" class="cc-tag" :class="s.status === '在营' ? 'grn' : 'org'">销售上报 {{ s.status === "在营" ? "已入库" : s.status }}</span>
          <span v-else-if="s.status !== '在营'" class="cc-tag org">{{ s.status }} {{ s.offlineReason }}</span>
        </div>
      </header>
      <div v-if="offline" class="cc-warn">连不上服务器：只显示计划里的信息。现在打卡会先存在手机里，联网后自动上传</div>
      <section>
        <button class="cc-btn pri lg wide" :disabled="!s.canCheckin" @click="S.sheet = { kind: 'checkin', store: s.code }">{{ today ? "再打一次卡" : "到店打卡" }}</button>
        <div class="cc-sub sales-checkin-help">
          <template v-if="!s.canCheckin">属于 {{ dshort(s.district?.name) || "别的区县" }}，由 {{ s.owner?.name ?? "（未分配）" }} 负责；排进自己的计划后才能打卡</template>
          <template v-else-if="today">今天已打卡：{{ hhmm(today.deviceTime) }} {{ today.reviewStatus === "待复核" ? "待复核" : "有效" }} 今天再打会合并为一次拜访，以最后一次为准</template>
          <template v-else>要拍门头照，定位距门店 ≤{{ S.home?.rules.radius ?? 300 }} 米为正常{{ s.plan ? "" : "；不在计划内，标“计划外”、不占名额" }}</template>
        </div>
        <button v-if="canPlan" class="cc-btn wide" :disabled="planning" @click="addToday"><span v-html="ic('calendar', 16)" />排进今天的计划</button>
      </section>
      <section v-if="s.canCheckin">
        <h3 class="cc-h2">
          跑店录音
          <span class="cc-sub">今天</span>
        </h3>
        <div class="sales-record-actions">
          <button v-if="recHere" class="cc-btn" @click="stopRec">停止录音 {{ mmss(rec.active!.sec) }}</button>
          <button v-else class="cc-btn" :disabled="!!rec.active || rec.starting" @click="startRec(s.code, s.name)">
            <span v-html="ic('mic')" />
            {{ rec.starting ? "正在打开麦克风…" : "开始录音" }}
          </button>
          <span v-if="!recs.length" class="cc-sub">今天还没有录音</span>
        </div>
        <div v-for="(r, i) in recs" :key="r.clientId" class="sales-recording">
          <span>第 {{ i + 1 }} 段 {{ hhmm(r.startedAt) }} 开始 {{ r.status === "录制中" ? (rec.active?.clientId === r.clientId ? "录制中" : "没有录上") : mmss(r.durationS ?? 0) }}</span>
          <span class="cc-sub">{{ recState(r) }}{{ r.interrupted ? " 中断" : "" }}</span>
          <MediaPreview v-if="r.status === '已上传'" kind="recording" :id="r.clientId" />
        </div>
        <div v-if="!rec.awake" class="cc-sub sales-checkin-help">这台手机拿不到常亮，录音时别锁屏</div>
      </section>
      <section>
        <h3 class="cc-h2">为什么去</h3>
        <div v-if="item" class="cc-tip">
          <div class="cc-sub">{{ LANE[item.lane]?.n ?? item.lane }} 周{{ DAYN[posOf(item).d] }} 第 {{ posOf(item).n }} 站</div>
          <div>{{ nodot(item.reason) || "手动添加" }}</div>
        </div>
        <div v-else class="cc-sub">不在本周计划{{ s.scale === "全国连锁" ? "：全国连锁，排除出拓新" : "" }}</div>
      </section>
      <section v-if="s.canCheckin">
        <h3 class="cc-h2">
          门店档案
          <span v-if="prof.t" class="cc-sub">{{ hm(prof.t) }} {{ prof.who }} 更新</span>
        </h3>
        <div v-if="prof.rows.length" class="cc-kv">
          <template v-for="[k, v] in prof.rows" :key="k">
            <span>{{ k }}</span>
            <span>{{ v }}</span>
          </template>
        </div>
        <div v-else class="cc-sub">还没人填过。打卡时在拜访清单里填，下次自动带出</div>
      </section>
      <section>
        <h3 class="cc-h2">做什么、带什么</h3>
        <div class="cc-kv">
          <span>做什么</span>
          <span>{{ todo.act }}</span>
          <span>带什么</span>
          <span>{{ todo.bring }}</span>
        </div>
      </section>
      <section>
        <h3 class="cc-h2">上次情况</h3>
        <div v-if="s.ledger" class="cc-kv">
          <span>月均用奶</span>
          <span>
            <b>{{ s.ledger.box.toFixed(1) }}</b>
            箱（
            {{ s.ledger.mb.join("、") }}
            ）
          </span>
          <span>最近订货</span>
          <span>
            {{ s.ledger.last ?? "—" }}
            <template v-if="s.ledger.warn">
              <span class="sales-supply-warning">截至 {{ s.ledger.end.slice(5).replace("-", "/") }} 已断 {{ s.ledger.gap }} 天</span>
            </template>
          </span>
        </div>
        <div v-else class="cc-sub">{{ s.coop === "past_coop" ? "曾经合作，近期没有订货。" : "未合作，账本里没有这家店。" }}</div>
        <ul v-if="s.visits.length" class="sales-history">
          <li v-for="v in s.visits" :key="v.code">
            <div class="sales-history-meta cc-sub">
              <span>{{ hm(v.deviceTime) }} {{ v.salesperson }}</span>
              <span v-if="v.reviewStatus !== '无需'" class="cc-tag" :class="v.reviewStatus === '待复核' || v.reviewStatus === '驳回' ? 'org' : ''">{{ v.reviewStatus }}</span>
            </div>
            <div>{{ v.result ? (RESULTS[v.result as ResultKey] ?? v.result).replaceAll(' · ', '，') : "—" }}{{ v.note ? `：${v.note}` : "" }}</div>
          </li>
        </ul>
        <div v-else class="cc-sub sales-checkin-help">还没有打卡记录</div>
      </section>
      <section v-if="s.ledger?.mix">
        <h3 class="cc-h2">采购金额</h3>
        <div class="cc-kv">
          <span>奶制品</span><span>{{ yuan(s.ledger.mix.milk) }}</span>
          <span>咖啡</span><span>{{ yuan(s.ledger.mix.coffee) }}</span>
          <span>辅料</span><span>{{ yuan(s.ledger.mix.aux) }}</span>
          <span>其他</span><span>{{ yuan(s.ledger.mix.other) }}</span>
        </div>
      </section>
      <section class="sales-contact">
        <div>
          <span v-html="ic('mapPin')" />
          <span>{{ s.address || "—" }}</span>
          <a class="cc-btn sm" :href="navUrl" target="_blank" rel="noopener">
            <span v-html="ic('navigation')" />
            导航
          </a>
        </div>
        <div>
          <span v-html="ic('phone')" />
          <StorePhone :key="s.code" :code="s.code" :masked="s.snapshot?.tel" />
        </div>
        <div>
          <span v-html="ic('clock')" />
          <span v-if="s.snapshot?.hours">{{ s.snapshot.hours }}</span>
          <span v-else class="cc-sub">高德未标营业时间</span>
        </div>
      </section>
      <details class="sales-mini">
        <summary class="cc-sub">门店位置</summary>
        <MapView class="sales-mini-map" still :zoom-control="false" :pins="miniPin" :fit-key="s.code" :fit-to="[[s.lng, s.lat]]" :max-zoom="17" :padding="[0, 0, 0, 0]" />
      </details>
    </template>
  </div>
</template>

<script setup lang="ts">
import MediaPreview from "@/components/MediaPreview.vue";
import StorePhone from "@/components/StorePhone.vue";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { phoneGet, usePhone } from "@/phone";
import { ApiError } from "@/api/client";
import MapView from "@/components/MapView.vue";
import { type MapPin, useMap } from "@/map";
import { dshort, esc, hm, ic, mmss, nodot, showToast, yuan } from "@/ui";
import { planCall } from "@/sales/plan";
import { rec, startRec, stopRec } from "@/sales/recording";
import { itemOf, posOf, recsOf, type RecRow, S } from "@/sales/state";
import { todoOf } from "@shared/checkin";
import { BIZ_LABEL, COOP_LABEL } from "@shared/tags";
import { DAYN, FORM_FIELDS, filled, LANE, RESULTS, type ResultKey, showVal } from "@shared/visit";

type Visit = { code: string; salesperson: string | null; deviceTime: string; serverTime: string; reviewStatus: string; result: string | null; note: string | null; answers: Record<string, unknown> };
export type StoreView = {
  code: string; name: string; bizType: string | null; address: string | null; lng: number; lat: number; status: string; scale: string | null; source: string; offlineReason: string | null;
  district: { code: string; name: string } | null; owner: { code: string; name: string } | null; coop: string | null; tags: Record<string, unknown>; outsideCity?: string | null;
  snapshot: { tel: string | null; hours: string | null; paused: boolean | null } | null;
  plan: { lane: string; reason: string | null } | null; canCheckin: boolean; canViewContact: boolean; visits: Visit[];
  ledger: { end: string; months: string[]; mb: number[]; box: number; last: string | null; gap: number | null; warn: number | boolean | null; drop: boolean; mix?: { milk: number; coffee: number; aux: number; other: number } } | null;
};
const ACTIVE = ["coop_multi", "coop_milk_only", "coop_aux_only", "coop_other"];

const route = useRoute(), router = useRouter();
const { layers, fit } = useMap();
const phone = usePhone();
const s = ref<StoreView | null>(null), err = ref("");
const code = computed(() => String(route.params.code ?? ""));
const item = computed(() => itemOf(code.value));
// 不在计划里的店可以自己排进今天（本城任意门店，排进来后外区店也能打卡）
const canPlan = computed(() => !!s.value && !item.value && !!S.home?.plan && ["在营", "疑似关店"].includes(s.value.status) && s.value.scale !== "全国连锁" && !s.value.outsideCity);
const planning = ref(false);
async function addToday() {
  const v = s.value, d = S.home?.week.today;
  if (!v || d == null || planning.value) return;
  planning.value = true;
  try {
    const r = await planCall<{ over: boolean }>("/items", { store: v.code, day: d });
    showToast(`已排进今天：${esc(v.name)}${r.over ? "（今天超名额了）" : ""}`);
    S.recordsKey++;
    await load();
  } catch (e) { showToast(esc(e instanceof ApiError ? e.message : "没排上，请检查网络后重试")); } finally { planning.value = false; }
}
const isCust = computed(() => !!s.value?.coop && ACTIVE.includes(s.value.coop));
const todo = computed(() => todoOf(item.value?.lane ?? (s.value?.plan?.lane ?? null), !!s.value?.ledger?.drop));
const backTxt = computed(() => {
  const from = window.history.state?.back;
  if (from?.startsWith("/sales/records")) return "返回我的记录";
  if (phone.value && from === "/sales/search") return "返回搜门店";
  if (phone.value && from === "/sales/fin") return "返回客户采购";
  return "返回路线";
});
const back = () => (window.history.state?.back ? router.back() : router.push("/sales"));
const hhmm = (t: string) => hm(t).split(" ")[1];
const ymdBJ = (t: string | Date) => new Date(new Date(t).getTime() + 8 * 3600_000).toISOString().slice(0, 10);
// 今天（北京日期）本人的有效打卡：最新一条
const today = computed(() => s.value?.visits.find((v) => v.salesperson === S.home?.me.name && v.reviewStatus !== "驳回" && ymdBJ(v.deviceTime) === ymdBJ(new Date())) ?? null);
const recs = computed(() => recsOf(code.value));
const recHere = computed(() => rec.active?.store === code.value);
const navUrl = computed(() => s.value ? `https://uri.amap.com/navigation?to=${s.value.lng},${s.value.lat},${encodeURIComponent(s.value.name)}&mode=car&callnative=1` : "#");
// 手机：从门店页回路线地图并选中这一站
function toMap() {
  const it = item.value;
  if (!it) return;
  S.day = it.disp; S.sel = it.store.code; S.mapMode = true;
  void router.push("/sales");
}
const recState = (r: RecRow) => (r.status === "已上传" ? "已上传" : r.status === "失败" ? "没录上" : r.status === "录制中" ? "" : "待上传");

const prof = computed(() => {
  const vs = (s.value?.visits ?? []).filter((v) => v.reviewStatus !== "驳回");
  const rows: [string, string][] = [];
  let t: string | null = null, who: string | null = null;
  for (const f of FORM_FIELDS.filter((x) => x.id !== "need")) {
    const v = vs.find((x) => filled(x.answers?.[f.id]));
    if (v) { rows.push([f.n, showVal(v.answers[f.id])]); if (!t || v.deviceTime > t) { t = v.deviceTime; who = v.salesperson; } }
  }
  const last = vs.find((x) => x.answers && Object.keys(x.answers).length);
  if (last && filled(last.answers.need)) rows.push(["上次需求", showVal(last.answers.need)]);
  return { rows, t, who };
});

const miniPin = computed<MapPin[]>(() => s.value ? [{ id: s.value.code, lng: s.value.lng, lat: s.value.lat, color: s.value.tags.warn || item.value?.lane === "1" ? "var(--t-red)" : "var(--pri)", shape: "drop" }] : []);
let sequence = 0;
async function load() {
  const current = code.value, id = ++sequence;
  err.value = "";
  try {
    const detail = await phoneGet<StoreView>(`/stores/${current}`, undefined, S.recordsKey);
    if (id !== sequence || code.value !== current) return;
    s.value = detail;
    S.sel = s.value.code;
    const r = S.home?.rules.radius ?? 300;
    layers.pins = miniPin.value;
    layers.circles = s.value.canCheckin ? [{ lng: s.value.lng, lat: s.value.lat, radiusM: r, color: "var(--pri)", dash: "4 3", fillOpacity: 0.05 }] : [];
    layers.areas = S.rings.map((x) => ({ code: x.code, rings: x.rings, color: "var(--ink-2)", weight: 1.2, fillOpacity: 0.03, dash: "4 4" }));
    fit([[s.value.lng, s.value.lat]], 16);
    offline.value = false;
  } catch (e) {
    if (id !== sequence || code.value !== current) return;
    // 离线：计划里的店用计划卡上的信息照样能打卡，打卡先存手机
    const it = itemOf(code.value);
    const real = e instanceof ApiError && e.status < 500; // 5xx 多半是网关连不上后端，也按离线处理
    if (real || !it) { err.value = real ? (e as Error).message : "连不上服务器，这家店不在本周计划里，联网后再打开"; return; }
    offline.value = true;
    s.value = {
      code: it.store.code, name: it.store.name, bizType: null, address: null, lng: it.store.lng, lat: it.store.lat, status: it.store.status, scale: null, source: "amap", offlineReason: null,
      district: it.store.district ? { code: "", name: it.store.district } : null, owner: null, coop: null, tags: {}, snapshot: null,
      plan: { lane: it.lane, reason: it.reason }, canCheckin: true, canViewContact: false, visits: [], ledger: null,
    };
    layers.pins = miniPin.value;
    fit([[it.store.lng, it.store.lat]], 16);
  }
}
const offline = ref(false);
watch(code, (c) => { s.value = null; if (c) void load(); }, { immediate: true });
// 打完卡、改完后刷新
watch(() => S.recordsKey, () => void load());
onBeforeUnmount(() => { sequence++; });
</script>

<style scoped>
.sales-back { align-self: flex-start; padding: 0; }
.sales-store h1 { margin: 0; font-size: 24px; line-height: 32px; overflow-wrap: anywhere; }
.sales-store > section { min-width: 0; }
.sales-store .cc-h2 { margin-bottom: 8px; }
.sales-store .cc-h2 .cc-sub { font-weight: 400; }
.sales-checkin-help { margin-top: 6px; }
.sales-record-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.sales-recording { display: flex; flex-wrap: wrap; gap: 4px 8px; border-bottom: 1px solid var(--ln); padding: 8px 0; font-size: 13px; }
.sales-recording audio { width: 100%; min-width: 0; height: 32px; }
.sales-supply-warning { color: var(--t-red); }
.sales-history { list-style: none; padding: 0; margin: 8px 0 0; }
.sales-history li { border-top: 1px solid var(--ln); padding: 8px 0; }
.sales-history-meta { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 6px; }
.sales-contact { border-top: 1px solid var(--ln); padding-top: 8px; }
.sales-contact > div { display: flex; align-items: center; gap: 8px; min-height: 28px; }
.sales-contact > div > span:first-child { color: var(--ink-2); flex: none; }
.sales-contact a.cc-btn { margin-left: auto; text-decoration: none; }
.sales-contact > div > span:nth-child(2) { overflow-wrap: anywhere; }
.sales-mini-map { height: 160px; border-radius: 8px; margin-top: 8px; }
.sales-mini summary { cursor: pointer; }
.sales-thumb { position: relative; display: block; width: 100%; height: 120px; padding: 0; border: 1px solid var(--ln); border-radius: 10px; overflow: hidden; background: var(--bg); cursor: pointer; flex: none; }
.sales-thumb-map { position: absolute; inset: 0; pointer-events: none; }
.sales-thumb-tag { position: absolute; right: 8px; bottom: 8px; z-index: 500; display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; border-radius: 999px; background: var(--surface); box-shadow: 0 1px 4px rgba(0,0,0,.18); font-size: 12px; color: var(--ink); }
/* 手机 */
.ss-ph { gap: 14px; }
.ss-hd { display: flex; align-items: center; gap: 8px; min-height: 40px; }
.ss-hd .sp { flex: 1; }
.ss-mic { width: 44px; height: 44px; border-radius: 22px; }
.ss-rec { border-radius: 20px; }
.ss-rec .rdot { width: 8px; height: 8px; border-radius: 4px; background: var(--t-red); }
.ss-ph .ph-sign .nm { cursor: default; }
.ss-ph .ph-row :deep(.cc-btn) { height: 32px; }
.ss-folds > details { border-top: 1px solid var(--ln); }
.ss-folds > details:last-child { border-bottom: 1px solid var(--ln); }
.ss-folds summary { list-style: none; display: flex; align-items: center; gap: 8px; min-height: 48px; font-size: 15px; cursor: pointer; }
.ss-folds summary::-webkit-details-marker { display: none; }
.ss-folds summary > :last-child { margin-left: auto; color: var(--ink-3); display: inline-flex; }
.ss-folds summary .cc-sub { margin-left: auto; }
.ss-folds summary .cc-sub + span { margin-left: 0; }
.ss-folds details[open] summary > :last-child { transform: rotate(180deg); }
.ss-folds details > :not(summary) { margin-bottom: 12px; }
.ss-bad { color: var(--t-red); }
.sales-actbar { position: sticky; bottom: -16px; z-index: 5; display: flex; gap: 8px; margin: 4px -16px -16px; padding: 10px 16px 12px; background: var(--surface); border-top: 1px solid var(--ln); }
.sales-actbar .cc-btn { flex: none; text-decoration: none; }
.sales-actbar .cc-btn.pri { flex: 1; }
.sales-actbar .rdot { width: 8px; height: 8px; border-radius: 4px; background: var(--t-red); }
</style>
