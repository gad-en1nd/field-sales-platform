<template>
  <template v-if="narrow">
    <MapView v-if="phoneMap" id="map" :areas="layers.areas" :dots="layers.dots" :pins="layers.pins" :lines="layers.lines"
      :fit-key="layers.fitKey" :fit-to="layers.fitTo" :max-zoom="layers.maxZoom" :zoom-control="false"
      @dot="layers.onDot?.($event)" @pin="layers.onPin?.($event)" @area="layers.onArea?.($event)" />
    <aside class="panel">
      <router-view v-if="phoneOk" :key="`${session.cityCode}`" />
      <div v-else class="cc-side ops-desk-only">
        <h1 class="cc-h1">{{ route.meta.title ?? "这一页" }}</h1>
        <p class="cc-sub">这一页表格多，手机上只开放计划、片区、客户采购和日报周报。请在电脑上打开地推作战台。</p>
        <button class="cc-btn" @click="router.replace('/ops/plan')">回到本周计划</button>
      </div>
    </aside>
    <nav class="tabbar ops-tabbar" aria-label="运营端导航">
      <button v-for="n in PHONE_NAV" :key="n.path" :class="{ on: phoneTab === n.path }" :aria-current="phoneTab === n.path ? 'page' : undefined" @click="router.push(`/ops/${n.path}`)" v-html="`${ic(n.icon)}${n.name}`" />
    </nav>
  </template>
  <template v-else>
    <nav class="sidenav" aria-label="主导航">
      <div class="rail-hd"><img src="/icon-96.png" alt=""><b>地推作战台</b>
        <span class="city">
          <select v-if="session.cities.length > 1" :value="session.cityCode" aria-label="切换城市" @change="setCity(($event.target as HTMLSelectElement).value)">
            <option v-for="c in session.cities" :key="c.code" :value="c.code">{{ c.name.replace(/市$/, "") }}</option>
          </select>
          <template v-else>{{ city?.name.replace(/市$/, "") }}</template>
        </span>
      </div>
      <template v-for="n in NAV" :key="n.path">
        <div v-if="n.group" class="nvg" :class="{ gap: n.group === ' ' }">{{ n.group.trim() }}</div>
        <router-link v-slot="{ navigate, isActive }" :to="`/ops/${n.path}`" custom>
          <button class="nv" :class="{ on: isActive }" :aria-current="isActive ? 'page' : undefined" :title="n.name" @click="navigate" v-html="`${ic(n.icon)}<span class=n>${n.name}</span>${badge(n.path) ? `<span class=c>${badge(n.path)}</span>` : ''}`" />
        </router-link>
      </template>
      <div class="rail-me">
        <button :aria-expanded="meOpen" @click="meOpen = !meOpen"><span class="av">{{ session.me?.user.name.slice(0, 1) }}</span><span class="nm">{{ session.me?.user.name }}</span><span class="role">{{ activeRole?.label }}</span></button>
        <div v-if="meOpen" class="rail-menu" @click="meOpen = false">
          <button v-if="(session.me?.roles.length ?? 0) > 1" @click="router.push('/role')">切换身份</button>
          <button @click="router.push('/password')">修改密码</button>
          <button @click="logout">退出登录</button>
        </div>
      </div>
    </nav>
    <MapView id="map" :areas="layers.areas" :dots="layers.dots" :pins="layers.pins" :lines="layers.lines"
      :fit-key="layers.fitKey" :fit-to="layers.fitTo" :max-zoom="layers.maxZoom"
      @dot="layers.onDot?.($event)" @pin="layers.onPin?.($event)" @area="layers.onArea?.($event)" />
    <aside class="panel">
      <router-view :key="`${session.cityCode}`" />
    </aside>
  </template>
</template>

<script setup lang="ts">
import "@/styles/ops-phone.css";
import "@/styles/phone-sign.css";
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from "vue";
import { useRoute, useRouter } from "vue-router";
import MapView from "@/components/MapView.vue";
import { provideMap } from "@/map";
import { activeRole, city, loadBadges, logout, opsBadges, session, setCity } from "@/session";
import { ic } from "@/ui";

// 运营端外壳：顶栏 + 左侧导航 + 侧栏/地图，或整宽工作页
const NAV: { path: string; icon: string; name: string; group?: string }[] = [
  { path: "today", icon: "listChecks", name: "今日待办" },
  { path: "areas", icon: "map", name: "片区", group: "跑店" }, { path: "plan", icon: "calendar", name: "本周计划" }, { path: "checks", icon: "clipboardCheck", name: "打卡复核" }, { path: "report", icon: "barChart", name: "日报周报" },
  { path: "lib", icon: "store", name: "全市门店", group: "门店数据" }, { path: "local", icon: "fileText", name: "跑店情报" }, { path: "fin", icon: "cart", name: "客户采购" },
  { path: "resale", icon: "arrowLR", name: "二批与内部往来" }, { path: "biz", icon: "pie", name: "经营画像" },
  { path: "update", icon: "refresh", name: "月度更新", group: " " },
  { path: "admin", icon: "settings", name: "设置" },
];
// 手机（<768）：只开放计划、片区、客户采购、日报周报、门店详情（只读看），其余在“更多”里提示去电脑
const PHONE_NAV = [{ path: "plan", icon: "calendar", name: "计划" }, { path: "areas", icon: "map", name: "片区" }, { path: "fin", icon: "cart", name: "采购" }, { path: "more", icon: "more", name: "更多" }];
const PHONE_OK = ["plan", "areas", "fin", "report", "more", "store"];
const meOpen = ref(false);
const route = useRoute(), router = useRouter();
const layers = provideMap();

const mq = matchMedia("(max-width: 767px)");
const narrow = ref(mq.matches);
const onMq = () => { narrow.value = mq.matches; };
onMounted(() => mq.addEventListener("change", onMq));
onBeforeUnmount(() => { mq.removeEventListener("change", onMq); document.body.className = ""; document.body.style.removeProperty("--side-w"); });

const badge = (path: string) => path === "today" ? opsBadges.checks + opsBadges.reports : path === "checks" ? opsBadges.checks : path === "update" ? opsBadges.update : 0;
watch(() => session.cityCode, loadBadges, { immediate: true });

const seg = computed(() => route.path.split("/")[2] ?? "");
const phoneOk = computed(() => PHONE_OK.includes(seg.value));
const phoneTab = computed(() => seg.value === "report" ? "more" : seg.value === "store" ? "" : seg.value);
const phoneMap = computed(() => seg.value === "areas");
// 手机打开默认落到今日待办，改落到本周计划；电脑上没有“更多”页
watchEffect(() => {
  if (narrow.value && (seg.value === "today" || seg.value === "")) void router.replace("/ops/plan");
  else if (!narrow.value && seg.value === "more") void router.replace("/ops/today");
});

const layout = computed(() => route.meta.layout as string | undefined);
watchEffect(() => { document.body.className = narrow.value ? `ph op${phoneMap.value ? " opmap" : " nomap"}` : "dk" + (layout.value === "page" ? " pg" : ""); });
// 地图页左栏宽度：片区、门店详情 520，跑店情报 560，其余随窗口（cc.css 的 --side-w）
watchEffect(() => { const w = route.meta.side as string | undefined; if (w && !narrow.value) document.body.style.setProperty("--side-w", `min(${w}, 45vw)`); else document.body.style.removeProperty("--side-w"); });
watchEffect(() => { document.title = `${route.meta.title ?? "运营端"} · 地推作战台`; });
</script>
