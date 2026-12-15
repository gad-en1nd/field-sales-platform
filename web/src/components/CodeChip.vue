<template>
  <button v-if="copy" type="button" class="cc-code" :class="{ ok }" :title="ok ? '已复制' : '点一下复制'" @click.stop="doCopy">{{ ok ? "已复制" : text }}</button>
  <span v-else class="cc-code">{{ text }}</span>
</template>

<script setup lang="ts">
// 编号胶囊：等宽字、浅灰底；默认点一下复制，复制后变绿 1 秒
import { ref } from "vue";
import { showToast } from "@/ui";

const props = withDefaults(defineProps<{ text: string; copy?: boolean }>(), { copy: true });
const ok = ref(false);
let t = 0;
// 先用剪贴板接口；浏览器不给权限时退回到选中隐藏文本再复制
function fallbackCopy(text: string) {
  const t = document.createElement("textarea");
  t.value = text; t.setAttribute("readonly", ""); t.style.cssText = "position:fixed;opacity:0;left:-9999px";
  document.body.appendChild(t); t.select();
  try { return document.execCommand("copy"); } catch { return false; } finally { t.remove(); }
}
async function doCopy() {
  let done = false;
  try { await navigator.clipboard.writeText(props.text); done = true; } catch { done = fallbackCopy(props.text); }
  if (!done) return showToast("没能复制，请手动选中");
  ok.value = true; clearTimeout(t); t = window.setTimeout(() => { ok.value = false; }, 1000);
}
</script>
