<template>
  <main class="signin-page">
    <div class="signin-card">
      <div class="signin-logo"><img src="/icon-96.png" alt=""><span>地推作战台</span></div>
      <h1>选择身份</h1>
      <div class="signin-sub">{{ session.me?.user.name }}，这个账号有 {{ session.me?.roles.length ?? 0 }} 个身份</div>
      <div class="signin-roles">
        <button v-for="r in session.me?.roles ?? []" :key="r.id" class="cc-card click signin-role" :class="{ on: r.id === session.me?.activeRoleId }" :aria-pressed="r.id === session.me?.activeRoleId" @click="pick(r.id)">
          <b>{{ r.label }}{{ r.salesperson ? ` ${r.salesperson}` : "" }}</b>
          <span>{{ r.city ?? "所有城市" }}{{ r.id === session.me?.activeRoleId ? " 当前" : "" }}</span>
        </button>
        <div v-if="!session.me?.roles.length" class="signin-sub">这个账号还没有可用的身份，请找运营开通</div>
      </div>
      <div v-if="err" class="signin-error" role="alert">{{ err }}</div>
      <div class="signin-footer"><button class="cc-btn txt" @click="logout">退出登录</button></div>
    </div>
  </main>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { useRouter } from "vue-router";
import { homePath, logout, pickRole, session } from "@/session";

const router = useRouter();
const err = ref("");
async function pick(id: number) {
  err.value = "";
  try {
    await pickRole(id);
    await router.replace(homePath());
  } catch (e) {
    err.value = (e as Error).message;
  }
}
</script>

<style scoped>
.signin-page { min-height: 100vh; display: flex; justify-content: center; align-items: flex-start; padding: 160px 32px; background: var(--rail-bg); }
.signin-card { width: 400px; max-width: 100%; margin: 0; padding: 32px; background: var(--surface); border: 1px solid var(--ln); border-radius: 12px; }
.signin-logo { display: flex; align-items: center; gap: 8px; font-weight: 600; }
.signin-logo img { width: 28px; height: 28px; border-radius: 4px; object-fit: cover; }
.signin-card h1 { margin: 20px 0 0; font-size: 24px; line-height: 32px; font-weight: 700; }
.signin-sub { margin-top: 2px; color: var(--ink-2); }
.signin-error { margin-top: 12px; font-size: 13px; color: var(--ink); }
.signin-footer { margin-top: 12px; text-align: center; }
@media (max-width: 767px) {
  .signin-page { padding: 48px 16px; }
  .signin-card { padding: 24px; }
}
.signin-roles { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.signin-role { width: 100%; padding: 10px 12px; text-align: left; color: var(--ink); }
.signin-role:not(.on) { border-color: var(--ln-2); }
.signin-role b { display: block; font-size: 14px; font-weight: 500; }
.signin-role > span { display: block; font-size: 13px; color: var(--ink-2); }
</style>
