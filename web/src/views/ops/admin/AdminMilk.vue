<template>
  <section class="milk-options">
    <div class="cc-sechd"><h2 class="cc-h2">现用牛奶选项<span v-if="list" class="n">{{ list.length }} 项</span></h2>
      <AdminCitySelect v-model="selected" :disabled="busy" />
    </div>
    <div v-if="err" class="cc-empty" role="alert">{{ err }}</div>
    <div v-else-if="!list" class="cc-empty" role="status">正在加载…</div>
    <template v-else>
      <div v-for="m in list" :key="m.id" class="milk-row">
        <span>{{ m.name }}</span>
        <span v-if="m.isDefault" class="cc-mut">默认</span>
        <button v-else class="cc-btn txt sm" :disabled="busy" @click="del(m)">删除</button>
      </div>
      <div class="milk-add">
        <input v-model="name" class="cc-input" aria-label="新增牛奶选项" placeholder="输入选项名称" maxlength="20" @keydown.enter="add">
        <button class="cc-btn pri" :disabled="busy || !name.trim()" @click="add">添加</button>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import AdminCitySelect from "@/components/AdminCitySelect.vue";
import { api } from "@/api/client";
import { city } from "@/session";
import { ask, esc, showToast } from "@/ui";

type Milk = { id: number; name: string; isDefault: boolean };
const list = ref<Milk[] | null>(null), err = ref(""), name = ref(""), busy = ref(false);
const selected = ref(city.value?.code ?? "");
let request = 0;

async function load(c: string) {
  const id = ++request;
  list.value = null; err.value = "";
  if (!c) return;
  try {
    const rows = await api.get<Milk[]>("/milk-brands", { city: c });
    if (id === request) list.value = rows;
  } catch (e) { if (id === request) err.value = (e as Error).message; }
}
watch(() => city.value?.code, (c) => { selected.value = c ?? ""; });
watch(selected, (c) => { name.value = ""; void load(c); }, { immediate: true });
async function add() {
  const n = name.value.trim(), c = selected.value;
  if (!n || !c || busy.value) return;
  busy.value = true;
  try {
    await api.post("/ops/milk-brands", { city: c, name: n });
    if (selected.value === c) { name.value = ""; await load(c); }
    showToast("已添加");
  } catch (e) { showToast(esc((e as Error).message)); } finally { busy.value = false; }
}
async function del(m: Milk) {
  const c = selected.value;
  if (!c || busy.value) return;
  const { choice } = await ask({ title: `删除「${m.name}」？`, body: "已填过的记录保留原文。", ok: "删除", danger: true });
  if (choice !== "ok" || selected.value !== c || busy.value) return;
  busy.value = true;
  try {
    await api.del(`/ops/milk-brands/${m.id}`, { city: c });
    if (selected.value === c) await load(c);
    showToast("已删除");
  } catch (e) { showToast(esc((e as Error).message)); } finally { busy.value = false; }
}
</script>

<style scoped>
.milk-options { width: 100%; max-width: 640px; }
.milk-options .cc-sechd { margin-bottom: 6px; }
.milk-row { display: flex; align-items: center; justify-content: space-between; min-height: 45px; padding: 8px 8px 8px 0; border-top: 1px solid var(--ln); }
.milk-row .cc-mut { font-size: 13px; }
.milk-add { display: flex; align-items: center; gap: 8px; padding-top: 12px; border-top: 1px solid var(--ln); }
.milk-add .cc-input { flex: 1; min-width: 0; padding: 0 10px; }
</style>
