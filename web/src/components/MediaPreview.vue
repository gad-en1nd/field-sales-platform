<template>
  <span v-if="expired || message" v-bind="$attrs" class="cc-sub media-status" role="status">{{ expired ? "已过保留期" : message }}</span>
  <audio v-else-if="kind === 'recording'" v-bind="$attrs" controls preload="none" :src="src" @error="check" />
  <button v-else v-bind="$attrs" type="button" class="media-thumb" aria-label="查看门头照" :title="title" @click="open">
    <img :src="src" alt="门头照" loading="lazy" @error="check">
  </button>
  <Teleport v-if="kind === 'photo'" to="body">
    <dialog ref="viewer" class="media-viewer" aria-label="门头照" @close="showLarge = false">
      <button type="button" class="cc-btn" @click="viewer?.close()">关闭</button>
      <template v-if="showLarge">
        <span v-if="expired || message" class="cc-sub media-status" role="status">{{ expired ? "已过保留期" : message }}</span>
        <img v-else :src="src" alt="门头照" @error="check">
      </template>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { mediaExpired } from "@/api/media";

defineOptions({ inheritAttrs: false });
const props = defineProps<{ kind: "photo" | "recording"; id: string | number; expired?: boolean; title?: string }>();
const src = computed(() => `/api/media/${props.kind}/${encodeURIComponent(props.id)}`);
const message = ref(""), showLarge = ref(false);
const viewer = ref<HTMLDialogElement>();
let request: AbortController | undefined;
watch(src, () => { request?.abort(); message.value = ""; viewer.value?.close(); }, { flush: "sync" });
onBeforeUnmount(() => request?.abort());

function open() {
  showLarge.value = true;
  viewer.value?.showModal();
}

async function check() {
  request?.abort();
  const controller = request = new AbortController();
  let expired = false;
  try { expired = await mediaExpired(src.value, controller.signal); } catch { /* 播放或下载失败 */ }
  if (!controller.signal.aborted) message.value = expired ? "已过保留期" : props.kind === "photo" ? "照片暂时无法查看" : "录音暂时无法播放";
}
</script>

<style scoped>
.media-thumb { padding: 0; border: 0; background: transparent; cursor: zoom-in; }
.media-thumb img { display: block; }
.media-status { display: inline-grid; place-items: center; text-align: center; }
.media-viewer { max-width: calc(100vw - 24px); padding: 12px; border: 0; border-radius: 8px; }
.media-viewer::backdrop { background: rgb(0 0 0 / 75%); }
.media-viewer img { display: block; max-width: 100%; max-height: calc(100vh - 96px); max-height: calc(100dvh - 96px); margin: 8px auto 0; }
.media-viewer .media-status { display: block; padding: 16px; }
</style>
