<template>
  <!-- 大字身份 + 细线行，不套黑块 -->
  <div class="cc-side ops-more">
    <div class="ph-who">
      <span class="av">{{ session.me?.user.name.slice(0, 1) }}</span>
      <div><b>{{ session.me?.user.name }}</b><div class="cc-sub">{{ activeRole?.label }}{{ session.cities.length > 1 ? "" : ` · ${session.cities[0]?.name ?? ""}` }}</div></div>
    </div>
    <label v-if="session.cities.length > 1" class="ops-city"><span class="cc-sub">城市</span>
      <select class="cc-select" :value="session.cityCode" aria-label="切换城市" @change="setCity(($event.target as HTMLSelectElement).value)">
        <option v-for="c in session.cities" :key="c.code" :value="c.code">{{ c.name }}</option>
      </select></label>
    <div class="ph-lh">手机上可以用</div>
    <div class="ph-rows">
      <button class="ph-row" @click="router.push('/ops/report')"><span class="t"><b>日报周报</b></span><span class="chev" v-html="ic('chevronRight', 16)" /></button>
    </div>
    <div class="ph-lh">在电脑上做</div>
    <div class="ph-rows">
      <button v-for="n in DESK" :key="n" class="ph-row dim" @click="showToast(`${n}表格多，请在电脑上打开地推作战台`)"><span class="t"><b>{{ n }}</b></span><span class="r"><span v-html="ic('monitor', 16)" />电脑</span></button>
    </div>
    <div class="ph-lh">账号</div>
    <div class="ph-rows">
      <button v-if="(session.me?.roles.length ?? 0) > 1" class="ph-row" @click="router.push('/role')"><span class="t"><b>切换身份</b></span><span class="chev" v-html="ic('chevronRight', 16)" /></button>
      <button class="ph-row" @click="router.push('/password')"><span class="t"><b>修改密码</b></span><span class="chev" v-html="ic('chevronRight', 16)" /></button>
      <button class="ph-row danger" @click="out"><span class="t"><b>退出登录</b></span></button>
    </div>
  </div>
</template>

<script setup lang="ts">
// 运营端手机版的“更多”：日报周报 + 只能在电脑上做的入口 + 账号
import { useRouter } from "vue-router";
import { activeRole, logout, session, setCity } from "@/session";
import { ask, ic, showToast } from "@/ui";

const router = useRouter();
const DESK = ["今日待办", "打卡复核", "全市门店", "跑店情报", "二批与内部往来", "经营画像", "月度更新", "设置"];
async function out() {
  if ((await ask({ title: "退出登录？", body: "退出后要重新输手机号和密码。", ok: "退出", danger: true })).choice === "ok") await logout();
}
</script>

<style scoped>
.ops-more { gap: 0; background: var(--surface); }
.ops-city { display: flex; align-items: center; gap: 12px; margin-top: 12px; }
.ops-city .cc-select { flex: 1; font-size: 16px; }
.ph-row.dim .t b { font-weight: 500; color: var(--ink-2); }
.ph-row .r { flex: none; display: inline-flex; align-items: center; gap: 4px; font-size: 13px; color: var(--ink-3); }
</style>
