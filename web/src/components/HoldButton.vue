<template>
  <button type="button" class="cc-btn danger-solid hold-btn" :disabled="disabled" @pointerdown="start" @pointerup="stop" @pointerleave="stop" @pointercancel="stop"
    @keydown.space.prevent="key" @keydown.enter.prevent="key" @keyup.space="stop" @keyup.enter="stop" @contextmenu.prevent>
    <span class="hold-fill" :style="{ width: `${p * 100}%` }" /><span class="hold-txt"><slot /></span>
  </button>
</template>

<script setup lang="ts">
// 按住确认：按住 ms 毫秒才触发 confirm，松手、移开就取消；键盘按住空格或回车同理
import { onBeforeUnmount, ref } from "vue";

const props = withDefaults(defineProps<{ ms?: number; disabled?: boolean }>(), { ms: 1500 });
const emit = defineEmits<{ confirm: [] }>();
const p = ref(0);
let raf = 0, t0 = 0;
function tick() {
  p.value = Math.min(1, (performance.now() - t0) / props.ms);
  if (p.value >= 1) { raf = 0; emit("confirm"); } else raf = requestAnimationFrame(tick);
}
function start(e?: PointerEvent) {
  if (props.disabled || raf || (e && e.button !== 0)) return;
  t0 = performance.now(); raf = requestAnimationFrame(tick);
}
const key = (e: KeyboardEvent) => { if (!e.repeat) start(); };
function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; if (p.value < 1) p.value = 0; }
onBeforeUnmount(stop);
</script>

<style scoped>
.hold-btn { position: relative; overflow: hidden; touch-action: none; user-select: none; -webkit-user-select: none; }
.hold-fill { position: absolute; inset: 0 auto 0 0; background: rgba(255, 255, 255, .28); pointer-events: none; }
.hold-txt { position: relative; }
</style>
