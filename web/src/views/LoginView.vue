<template>
  <main class="signin-page">
    <form class="signin-card" @submit.prevent="submit">
      <div class="signin-logo"><img src="/icon-96.png" alt=""><span>地推作战台</span></div>
      <h1>登录</h1>
      <div class="signin-sub">忘记密码请找运营重置</div>
      <label for="phone">手机号</label>
      <input id="phone" v-model.trim="phone" class="cc-input" inputmode="numeric" autocomplete="username" maxlength="11" placeholder="11 位手机号" required>
      <label for="pw">密码</label>
      <input id="pw" v-model="password" class="cc-input" type="password" autocomplete="current-password" placeholder="输入密码" required>
      <button class="cc-btn pri wide signin-submit" :disabled="busy">{{ busy ? "登录中…" : "登录" }}</button>
      <div v-if="err" class="signin-error" role="alert">{{ err }}</div>
    </form>
  </main>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { useRouter } from "vue-router";
import { homePath, login } from "@/session";

const router = useRouter();
const phone = ref(""), password = ref(""), err = ref(""), busy = ref(false);

async function submit() {
  err.value = "";
  busy.value = true;
  try {
    await login(phone.value, password.value);
    password.value = "";
    await router.replace(homePath());
  } catch (e) {
    err.value = (e as Error).message;
  } finally {
    busy.value = false;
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
.signin-card label { display: block; margin: 12px 0 6px; font-size: 13px; font-weight: 500; color: var(--ink-2); }
.signin-card label:first-of-type { margin-top: 16px; }
.signin-card .cc-input { display: block; width: 100%; padding: 0 10px; }
.signin-card .cc-input::placeholder { color: var(--ink-2); }
.signin-submit { height: 40px; margin-top: 20px; font-size: 14px; font-weight: 600; }
.signin-error { margin-top: 12px; font-size: 13px; color: var(--ink); }
.signin-footer { margin-top: 12px; text-align: center; }
@media (max-width: 767px) {
  .signin-page { padding: 48px 16px; }
  .signin-card { padding: 24px; }
}
</style>
