<template>
  <div class="cc-side sales-me">
    <!-- 不套黑块，名字用大字、头像浅灰圆；下面是待办和账号 -->
    <div class="ph-who">
      <span class="av">{{ S.home?.me.avatarChar ?? name.slice(-1) }}</span>
      <div>
        <b>{{ name }}</b>
        <div class="cc-sub">销售 · {{ S.home?.areas.map((a) => dshort(a.name)).join("、") || "片区未分配" }}</div>
      </div>
    </div>
    <SalesHead :phone="true" />
    <div class="ph-rows">
      <div v-if="sync.pending || sync.dead" class="ph-row"><span class="t"><b>没传上去的</b><span>{{ sync.dead ? `${sync.dead} 条传不上去，点顶上的“查看”处理` : `${sync.pending} 条，联网后自动传` }}</span></span></div>
      <div class="ph-row"><span class="t"><b>本周</b><span>{{ weekLabel() }}</span></span></div>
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
// 销售端手机版“我的”：头像片区、交接提示、切换身份 / 改密码 / 退出
import { computed } from "vue";
import { useRouter } from "vue-router";
import { logout, session } from "@/session";
import { ask, dshort, ic } from "@/ui";
import { weekLabel } from "@/week";
import { S } from "@/sales/state";
import { sync } from "@/sales/outbox";
import SalesHead from "./SalesHead.vue";

const router = useRouter();
const name = computed(() => S.home?.me.name ?? session.me?.user.name ?? "");
async function out() {
  if ((await ask({ title: "退出登录？", body: "退出后要重新输手机号和密码。", ok: "退出", danger: true })).choice === "ok") await logout();
}
</script>

<style scoped>
.sales-me { gap: 12px; background: var(--surface); }
</style>
