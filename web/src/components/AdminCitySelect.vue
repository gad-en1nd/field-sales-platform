<template>
  <label v-if="activeRole?.role === 'hq_admin'" class="cc-sub admin-city">
    城市
    <select v-model="selected" class="cc-select" :disabled="disabled">
      <option v-for="c in session.cities" :key="c.code" :value="c.code">{{ c.name }}</option>
    </select>
  </label>
</template>

<script setup lang="ts">
import { activeRole, session } from "@/session";

defineProps<{ disabled?: boolean }>();
const selected = defineModel<string>({ required: true });
</script>

<style scoped>
.admin-city { display: inline-flex; align-items: center; gap: 8px; }
</style>
