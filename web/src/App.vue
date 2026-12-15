<template>
  <div v-if="!route.matched.length" role="status" style="padding:12vh 20px;text-align:center;font:16px/2 system-ui,sans-serif;color:#37352f">
    {{ startupError || "正在打开地推作战台…" }}<br>
    <button class="cc-btn sm" type="button" @click="retryStartup">重新加载</button>
  </div>
  <router-view v-else-if="session.me || route.path === '/login'" :key="session.version" />
  <div class="toast" :class="{ on: toast.html, undoable: toast.undo }" role="status" @mouseenter="pauseToast" @mouseleave="resumeToast">
    <span>{{ plain(toast.html) }}</span>
    <button v-if="toast.undo" class="undo" @click="undo">撤销<kbd>{{ isMac ? "⌘Z" : "Ctrl+Z" }}</kbd></button>
    <span v-if="toast.undo" :key="toast.seq" class="tbar" :style="{ animationDuration: `${toast.ms}ms`, animationPlayState: toast.paused ? 'paused' : 'running' }" />
  </div>
  <div v-if="dialog.ask" class="sheet dlg" @click.self="closeDialog(null)" @keydown.esc="closeDialog(null)">
    <div class="sbox" role="dialog" aria-modal="true" :aria-label="dialog.ask.title">
      <h2>{{ dialog.ask.title }}</h2>
      <p v-if="dialog.ask.body" class="dlgb">{{ dialog.ask.body }}</p>
      <input v-if="dialog.ask.input" v-model="dialog.value" class="tin" :placeholder="dialog.ask.input.placeholder" maxlength="200" autofocus @keydown.enter="submit">
      <div class="sacts">
        <button class="btn" @click="closeDialog(null)">取消</button>
        <button v-if="dialog.ask.alt" class="btn" @click="closeDialog('alt')">{{ dialog.ask.alt }}</button>
        <button class="btn fill" :class="{ danger: dialog.ask.danger }" :disabled="!ok" @click="closeDialog('ok')">{{ dialog.ask.ok ?? "确定" }}</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ApiError } from "@/api/client";
import { session } from "@/session";
import { closeDialog, dialog, hideToast, pauseToast, resumeToast, toast } from "@/ui";
// 提示条一律按纯文本显示（门店名等外部内容不能当 HTML 用）；调用方之前 esc() 过的部分在这里还原成原字
const plain = (s: string) => s.replace(/&(amp|lt|gt|quot);/g, (_, k: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"' })[k]!);

const route = useRoute();
const startupError = ref("");
void useRouter().isReady().catch((error) => {
  startupError.value = error instanceof ApiError && error.status === 407
    ? error.message : "页面加载失败或超时，请检查网络后重试";
});
const retryStartup = () => window.location.reload();
const ok = computed(() => !dialog.ask?.input?.required || !!dialog.value.trim());
const submit = () => { if (ok.value) closeDialog("ok"); };
function undo() {
  const f = toast.undo;
  hideToast();
  f?.();
}
// 提示条带撤销时，⌘Z / Ctrl+Z 直接撤销；焦点在输入框里时留给输入框自己的撤销
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
function onKey(e: KeyboardEvent) {
  if (!toast.undo || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z" || !(isMac ? e.metaKey : e.ctrlKey)) return;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  e.preventDefault(); undo();
}
onMounted(() => window.addEventListener("keydown", onKey));
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
</script>
