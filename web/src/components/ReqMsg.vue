<template>
  <template v-if="m">{{ m[1] }}<span class="req-tip">把这个编号发给技术就能查到原因</span><CodeChip :text="m[2]!" />{{ m[3] }}</template>
  <template v-else>{{ text }}</template>
</template>

<script setup lang="ts">
// 出错提示里的请求编号（“……（编号 xxx）”）显示成可复制的编号胶囊
import { computed } from "vue";
import CodeChip from "@/components/CodeChip.vue";

const props = defineProps<{ text: string }>();
const m = computed(() => /^([\s\S]*?)（编号 ([^）\s]+)）([\s\S]*)$/.exec(props.text));
</script>

<style scoped>
.req-tip { margin: 0 6px 0 8px; }
</style>
