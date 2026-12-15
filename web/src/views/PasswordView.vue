<template>
  <main class="signin-page">
    <form class="signin-card" @submit.prevent="submit">
      <div class="signin-logo"><img src="/icon-96.png" alt=""><span>地推作战台</span></div>
      <h1>{{ forced ? "修改初始密码" : "修改密码" }}</h1>
      <div class="signin-sub">至少 8 位，同时有字母和数字{{ forced ? "" : "。改好后其他设备上的登录会退出" }}</div>
      <label for="old">原密码</label>
      <input id="old" v-model="oldPw" class="cc-input" type="password" autocomplete="current-password" placeholder="输入原密码" required>
      <label for="new">新密码</label>
      <input id="new" v-model="newPw" class="cc-input" type="password" autocomplete="new-password" placeholder="输入新密码" required>
      <label for="again">再输一次</label>
      <input id="again" v-model="again" class="cc-input" type="password" autocomplete="new-password" placeholder="再输一次新密码" required>
      <button class="cc-btn pri wide signin-submit" :disabled="busy">{{ forced ? "保存并继续" : "保存" }}</button>
      <div v-if="err" class="signin-error" role="alert">{{ err }}</div>
      <div class="signin-footer">
        <button v-if="forced" type="button" class="cc-btn txt" @click="logout">退出登录</button>
        <button v-else type="button" class="cc-btn txt" @click="back">返回</button>
      </div>
    </form>
  </main>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { api } from "@/api/client";
import { homePath, loadSession, logout, session } from "@/session";
import { showToast } from "@/ui";

const router = useRouter();
const oldPw = ref(""), newPw = ref(""), again = ref(""), err = ref(""), busy = ref(false);
// 新号不强制首登改密；mustChange 只用于旧数据兜底。平时从头像菜单进来，是本人主动改
const forced = computed(() => !!session.me?.mustChange);
const back = () => (history.state?.back ? router.back() : router.replace(homePath()));

async function submit() {
  err.value = "";
  if (newPw.value !== again.value) { err.value = "两次输入的新密码不一样"; return; }
  busy.value = true;
  try {
    await api.post("/auth/password", { oldPassword: oldPw.value, newPassword: newPw.value });
    const wasForced = forced.value;
    await loadSession();
    if (!wasForced) showToast("密码已修改");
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
