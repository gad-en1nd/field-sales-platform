<template>
  <span class="store-phone">
    <template v-if="revealed">
      <a v-for="(number, i) in numbers" :key="i" :href="`tel:${number.replace(/[^0-9+*#,;]/g, '')}`">{{ number }}</a>
      <span v-if="!numbers.length" class="cc-sub">高德无公开电话</span>
    </template>
    <template v-else-if="masked">
      <span>{{ masked }}</span>
      <button class="cc-btn sm" :disabled="busy" @click="reveal">{{ busy ? "正在查看…" : "显示号码" }}</button>
    </template>
    <span v-else class="cc-sub">高德无公开电话</span>
    <span v-if="error" class="cc-sub" role="alert">{{ error }}</span>
  </span>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { requireAccountScope } from "@/adapters/web/account";
import { apiRequest, ApiError, withVerifiedAccount } from "@/api/client";

const props = defineProps<{ code: string; masked?: string | null }>();
const numbers = ref<string[]>([]), error = ref(""), revealed = ref(false), busy = ref(false);
let request: AbortController | undefined;
function clear() {
  request?.abort();
  numbers.value = [];
  revealed.value = false;
  busy.value = false;
  error.value = "";
}
onMounted(() => window.addEventListener("pagehide", clear));
onBeforeUnmount(() => { window.removeEventListener("pagehide", clear); clear(); });

async function reveal() {
  const controller = request = new AbortController();
  busy.value = true;
  error.value = "";
  try {
    const { phone } = await withVerifiedAccount(requireAccountScope(), (signal) => {
      if (controller.signal.aborted) throw controller.signal.reason;
      return apiRequest<{ phone: string | null }>("POST", `/stores/${encodeURIComponent(props.code)}/phone`, undefined, { signal });
    });
    if (controller.signal.aborted) return;
    numbers.value = phone?.split(/[;；/、,，]+/).map((s) => s.trim()).filter((s) => /\d/.test(s)) ?? [];
    revealed.value = true;
  } catch (e) {
    if (!controller.signal.aborted) error.value = e instanceof ApiError && e.status === 429 ? "查看太频繁，稍后再试" : (e as Error).message;
  } finally { if (!controller.signal.aborted) busy.value = false; }
}
</script>

<style scoped>
.store-phone { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; }
.store-phone a { color: var(--blue); text-decoration: underline; }
</style>
