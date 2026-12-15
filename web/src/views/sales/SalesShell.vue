<template>
  <template v-if="!phone">
    <nav class="sidenav" aria-label="销售端导航">
      <div class="rail-hd"><img src="/icon-96.png" alt="地推作战台"></div>
      <button v-for="n in NAV" :key="n.path" class="nv" :class="{ on: tab === n.path }" :aria-current="tab === n.path ? 'page' : undefined" @click="go(n.path)" v-html="`${ic(n.icon)}<span class=n>${n.name}</span>`" />
      <button class="nv" @click="S.sheet = { kind: 'report' }" v-html="`${ic('plusCircle')}<span class=n>上报新店</span>`" />
      <button v-if="sync.pending || sync.dead" class="syncchip" :class="{ bad: sync.dead }" @click="S.sheet = null; showJobs = true">{{ syncTxt }}</button>
      <div class="rail-me">
        <button :aria-expanded="meOpen" :title="session.me?.user.name" @click="meOpen = !meOpen"><span class="av">{{ S.home?.me.avatarChar ?? session.me?.user.name.slice(-1) }}</span><span class="nm">{{ session.me?.user.name }}</span></button>
        <div v-if="meOpen" class="rail-menu" @click="meOpen = false">
          <button v-if="(session.me?.roles.length ?? 0) > 1" @click="router.push('/role')">切换身份</button>
          <button @click="router.push('/password')">修改密码</button>
          <button @click="logout">退出登录</button>
        </div>
      </div>
    </nav>
  </template>
  <MapView v-if="mapLayers" :key="phone ? 'phone' : 'desktop'" id="map" :areas="mapLayers.areas" :dots="mapLayers.dots" :pins="mapLayers.pins" :lines="mapLayers.lines" :circles="mapLayers.circles"
    :fit-key="mapLayers.fitKey" :fit-to="mapLayers.fitTo" :max-zoom="mapLayers.maxZoom" :padding="pad" :zoom-control="!phone" :route-first="phone"
    @dot="layers.onDot?.($event)" @pin="layers.onPin?.($event)" @area="layers.onArea?.($event)" />
  <aside class="panel">
    <div v-if="gatePaused" class="syncbar bad" role="status">
      <span>{{ GATE_MESSAGE }}</span><span class="sp" /><button @click="retry">重试</button>
    </div>
    <div v-if="phone && (sync.pending || sync.dead)" class="syncbar" :class="{ bad: sync.dead }">
      <span>{{ syncTxt }}</span><span class="sp" />
      <button @click="showJobs = true">查看</button>
    </div>
    <router-view v-slot="{ Component }">
      <KeepAlive :include="phone && (route.path === '/sales/search' || route.params.code) ? ['SalesSearch'] : []">
        <component :is="Component" />
      </KeepAlive>
    </router-view>
  </aside>
  <nav v-if="phone" class="tabbar sales-tabbar" aria-label="销售端导航">
    <button v-for="n in PHONE_NAV" :key="n.path" :class="{ on: tab === n.path }" :aria-current="tab === n.path ? 'page' : undefined" @click="go(n.path)" v-html="`${ic(n.icon)}${n.name}`" />
  </nav>
  <div v-if="rec.active" class="recbar"><span class="rdot" />录音中 · {{ rec.active.storeName }} · {{ mmss(rec.active.sec) }}<button @click="stopRec">停止</button></div>
  <CheckinSheet v-if="S.sheet?.kind === 'checkin'" :key="S.sheet.store" :store-code="S.sheet.store" :edit="S.sheet.edit" @close="S.sheet = null" @done="onDone" />
  <ReportSheet v-else-if="S.sheet?.kind === 'report'" :init-name="S.sheet.name" @close="S.sheet = null" @done="onReported" />
  <HandoverSheet v-else-if="S.sheet?.kind === 'hand'" :code="S.sheet.code" @close="S.sheet = null" />
  <div v-if="showJobs" class="sheet" @click.self="showJobs = false">
    <div class="sbox" role="dialog" aria-label="待上传">
      <h2>还没传上去的</h2>
      <div class="sub">{{ gatePaused ? GATE_MESSAGE : `存在这台手机里，联网后按顺序自动传。${sync.lastError ? `上次失败：${sync.lastError}` : ""}` }}</div>
      <ul class="joblist">
        <li v-for="j in sync.jobs" :key="j.id"><div class="t">{{ j.label }}<div class="sub">{{ hm(j.at) }}{{ j.tries ? ` · 已重试 ${j.tries} 次` : "" }}</div>
          <div v-if="j.dead" class="err">传不上去：{{ j.dead }}</div></div>
          <template v-if="j.dead"><button class="btn" @click="revive(j.id)">再试</button><button class="btn ghost" @click="dropJob(j.id, j.label)">丢弃</button></template>
        </li>
      </ul>
      <div v-if="!sync.jobs.length" class="sub" style="margin-top:10px">都传完了</div>
      <div class="sacts"><button class="btn" :disabled="sync.running" @click="retry">{{ sync.running ? "正在传…" : gatePaused ? "重试" : "现在传" }}</button><button class="btn fill" @click="showJobs = false">关闭</button></div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 销售端外壳：电脑 / 平板是顶栏 + 左侧导航 + 侧栏 / 地图。
// 手机（<768）：各页整屏，路线页默认列表、点“地图”切整屏地图 + 浮卡；底部标签栏 路线 / 记录 / 采购 / 我的
// 上报新店放到路线页搜索框旁和搜索结果底部；改密码、切换身份、退出放到“我的”
import "@/styles/sales.css";
import "@/styles/phone-sign.css";
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from "vue";
import { useRoute, useRouter } from "vue-router";
import { gatePaused, GATE_MESSAGE } from "@/adapters/web/gate";
import HandoverSheet from "@/components/HandoverSheet.vue";
import MapView from "@/components/MapView.vue";
import { usePhone } from "@/phone";
import { provideMap, type MapLayers } from "@/map";
import { city, logout, session } from "@/session";
import { ask, hm, ic, mmss, showToast } from "@/ui";
import { discard, retrySync, revive, startSync, sync } from "@/sales/outbox";
import { rec, stopRec } from "@/sales/recording";
import { loadHome, loadRings, S } from "@/sales/state";
import CheckinSheet from "./CheckinSheet.vue";
import ReportSheet from "./ReportSheet.vue";

const NAV = [{ path: "route", icon: "route", name: "路线" }, { path: "records", icon: "list", name: "我的记录" }, { path: "fin", icon: "cart", name: "客户采购" }];
const PHONE_NAV = [{ path: "route", icon: "route", name: "路线" }, { path: "records", icon: "list", name: "记录" }, { path: "fin", icon: "cart", name: "采购" }, { path: "me", icon: "user", name: "我的" }];
const route = useRoute(), router = useRouter();
const layers = provideMap();
const tab = computed(() => (route.path.startsWith("/sales/records") ? "records" : route.path === "/sales/fin" ? "fin" : route.path === "/sales/me" ? "me" : "route"));
const go = (p: string) => router.push(p === "route" ? "/sales" : `/sales/${p}`);
const showJobs = ref(false);
const meOpen = ref(false);

const phone = usePhone();

// 手机只在路线页切到地图时显示地图；浮卡大约占底部 260px
const mapOn = computed(() => phone.value && route.path === "/sales" && S.mapMode);
// 首次打开才建图。nomap 已隐藏容器，离开时冻结图层，避免后台绘制门店和记录页的地图。
const mapLayers = computed<MapLayers | null>((previous) => {
  if (!phone.value) return tab.value === "fin" ? null : layers;
  if (mapOn.value) return { ...layers };
  return previous === layers ? null : previous ?? null;
});
const pad = computed<[number, number, number, number]>(() => (phone.value ? [72, 32, 24, 280] : [32, 64, 56, 40]));

const syncTxt = computed(() => sync.dead ? `${sync.dead} 条传不上去${sync.pending ? `，还有 ${sync.pending} 条没传` : ""}` : `还有 ${sync.pending} 条没传${sync.running ? "，正在传…" : ""}`);
async function dropJob(id: string, label: string) {
  if ((await ask({ title: `丢弃「${label}」？`, body: "这条不会再上传，手机里的照片和录音块也会删掉。", ok: "丢弃", danger: true })).choice !== "ok") return;
  await discard(id);
}

async function onDone() { S.sheet = null; await loadHome(); S.recordsKey++; }
async function retry() {
  await retrySync();
  if (!gatePaused.value) {
    await loadHome();
    if (!gatePaused.value) await loadRings();
  }
}
async function onReported(r: { store: string; mine?: boolean } | null) {
  S.sheet = null;
  S.recordsKey++;
  if (r) router.push(`/sales/store/${r.store}`);
}

let poll = 0;
onMounted(async () => {
  const home = gatePaused.value ? undefined : loadHome();
  startSync();
  // 定时刷新路线（计划可能被运营调整）
  poll = window.setInterval(() => { if (!document.hidden && !gatePaused.value) void loadHome(); }, 5 * 60_000);
  await home;
  if (!gatePaused.value) void loadRings();
});
onBeforeUnmount(() => { clearInterval(poll); document.body.className = ""; });
// 断过网、补传完了告诉一声
let hadError = false;
watch(() => sync.lastError, (e) => { if (e) hadError = true; });
watch(() => sync.pending, (n, o) => { if (o && !n && !sync.dead && hadError && !gatePaused.value) { hadError = false; showToast("离线时存的都传上去了"); void loadHome(); S.recordsKey++; } });
watchEffect(() => { document.body.className = phone.value ? `ph${mapOn.value ? " smap" : " nomap"}` : `dk sl${tab.value === "fin" ? " pg" : ""}`; });
watchEffect(() => { document.title = `${route.meta.title ?? "销售端"} · 地推作战台`; });
</script>

<style scoped>
/* 整条写进 :global()；写成 :global(body.ph) .sales-tabbar 会被编译成 body.ph，4 列落不到标签栏上 */
:global(body.ph .sales-tabbar) { grid-template-columns: repeat(4, minmax(0, 1fr)); }
</style>
