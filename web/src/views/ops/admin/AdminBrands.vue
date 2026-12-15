<template>
  <div v-if="err" class="cc-empty" role="alert">{{ err }}</div>
  <div v-else-if="!gs" class="cc-empty" role="status">正在加载…</div>
  <section v-else class="brands-section">
    <div class="cc-sechd brands-heading">
      <h2 class="cc-h2">品牌组<span class="n">{{ gs.length }} 个</span></h2><span class="sp" />
      <label class="cc-search"><span v-html="ic('search', 16)" /><input v-model="q" aria-label="搜品牌或门店" placeholder="搜品牌或门店"></label>
      <button class="cc-btn" @click="create">新建品牌组</button>
    </div>
    <details v-for="g in shown.slice(0, n)" :key="g.id" class="brands-group" :open="sel === g.id" @toggle="($event.target as HTMLDetailsElement).open ? (sel = g.id) : sel === g.id && (sel = null)">
      <summary><span class="brands-chevron" v-html="ic('chevronRight', 14)" /><b>{{ g.name }}</b><span class="cc-mut">{{ g.stores.length }} 家</span><span v-if="g.nameSource === 'manual'" class="cc-tag">已人工改名</span></summary>
      <div v-if="sel === g.id" class="brands-content">
        <div class="brands-controls"><input v-model.trim="rename" class="cc-input" aria-label="品牌组新名称" maxlength="30" :placeholder="g.name"><button class="cc-btn" :disabled="!rename || rename === g.name" @click="doRename(g)">改名</button></div>
        <div class="brands-table"><table class="cc-tb">
          <thead><tr><th>门店</th><th class="brands-district">区县</th><th class="brands-status">状态</th><th class="brands-source">归组</th><th class="brands-action"><span class="brands-sr">操作</span></th></tr></thead>
          <tbody><tr v-for="s in g.stores" :key="s.code">
            <td class="b">{{ s.name }}</td><td class="nw">{{ s.district ?? "—" }}</td><td class="nw">{{ s.status }}</td>
            <td class="nw cc-mut">{{ s.source === "manual" ? "人工调整" : "自动归组" }}</td><td class="r"><button class="cc-btn txt sm" @click="remove(g, s.code)">移出</button></td>
          </tr></tbody>
        </table></div>
        <div class="brands-controls"><input v-model.trim="find" class="cc-input" aria-label="搜门店调入品牌组" placeholder="搜门店名，调进这个组" @keydown.enter="search"><button class="cc-btn" @click="search">搜索</button></div>
        <div v-if="hits.length" class="brands-table"><table class="cc-tb">
          <thead><tr><th colspan="4">搜索结果</th></tr></thead>
          <tbody><tr v-for="h in hits" :key="h.code"><td class="b">{{ h.name }}</td><td class="nw brands-district">{{ h.district ?? "—" }}</td><td class="cc-mut brands-hit-group">{{ h.group ? `现在在“${h.group}”` : "未归组" }}</td>
            <td class="r brands-action"><button class="cc-btn sm" :disabled="h.groupId === g.id" @click="add(g, h.code)">调进来</button></td></tr></tbody>
        </table></div>
      </div>
    </details>
    <button v-if="shown.length > n" class="cc-btn txt brands-more" @click="n += 50">再显示 50 个</button>
  </section>
</template>

<script setup lang="ts">
// 品牌组：改名、调成员（从别的组移过来）、移出、新建
import { computed, ref, watch } from "vue";
import { api } from "@/api/client";
import { city } from "@/session";
import { ask, esc, ic, showToast } from "@/ui";

type G = { id: number; name: string; nameSource: string; stores: { code: string; name: string; district: string | null; status: string; source: string }[] };
type Hit = { code: string; name: string; district: string | null; group: string | null; groupId: number | null };
const gs = ref<G[] | null>(null), err = ref(""), q = ref(""), n = ref(50), sel = ref<number | null>(null);
const rename = ref(""), find = ref(""), hits = ref<Hit[]>([]);
const shown = computed(() => { const s = q.value.trim(); return (gs.value ?? []).filter((g) => !s || g.name.includes(s) || g.stores.some((x) => x.name.includes(s))); });
watch(sel, () => { rename.value = ""; find.value = ""; hits.value = []; });
const c = () => city.value!.code;
const run = async (f: () => Promise<unknown>, ok: string) => {
  try { await f(); showToast(ok); await load(c()); if (find.value) await search(); } catch (e) { showToast(esc((e as Error).message)); }
};
const doRename = (g: G) => run(() => api.put(`/ops/brand-groups/${g.id}`, { name: rename.value }), "已改名");
const remove = (g: G, s: string) => run(() => api.del(`/ops/brand-groups/${g.id}/members/${s}`), "已移出品牌组");
const add = (g: G, s: string) => run(() => api.post(`/ops/brand-groups/${g.id}/members`, { store: s }), "已调进这个组");
async function search() {
  if (!find.value) return;
  try { hits.value = await api.get<Hit[]>("/ops/brand-groups/stores", { city: c(), q: find.value }); } catch (e) { showToast(esc((e as Error).message)); }
}
async function create() {
  const { choice, value: name } = await ask({ title: "新建品牌组", ok: "新建", input: { placeholder: "品牌组名称", required: true } });
  if (choice !== "ok") return;
  try { const r = await api.post<{ id: number }>("/ops/brand-groups", { city: c(), name }); showToast("已新建，打开后搜门店调进来"); gs.value = [{ id: r.id, name, nameSource: "manual", stores: [] }, ...(gs.value ?? [])]; sel.value = r.id; }
  catch (e) { showToast(esc((e as Error).message)); }
}
async function load(x: string) {
  try { const r = await api.get<G[]>("/ops/brand-groups", { city: x }); const keep = (gs.value ?? []).filter((g) => !g.stores.length && !r.some((y) => y.id === g.id)); gs.value = [...keep, ...r]; }
  catch (e) { err.value = (e as Error).message; }
}
watch(() => city.value?.code, (x) => x && void load(x), { immediate: true });
</script>

<style scoped>
.brands-section { min-width: 0; }
.brands-heading { flex-wrap: wrap; margin-bottom: 6px; }
.brands-heading .cc-search { width: 200px; height: 32px; padding: 0 10px; }
.brands-heading .cc-search input { font-size: 13px; }
.brands-group { min-width: 0; border-top: 1px solid var(--ln); }
.brands-group summary { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 0; cursor: pointer; list-style: none; }
.brands-group summary::-webkit-details-marker { display: none; }
.brands-group summary b { font-weight: 500; overflow-wrap: anywhere; }
.brands-chevron { display: inline-flex; flex: none; color: var(--ink-2); }
.brands-group[open] .brands-chevron { transform: rotate(90deg); }
.brands-content { display: flex; flex-direction: column; gap: 12px; padding: 4px 0 24px 22px; }
.brands-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.brands-controls .cc-input { width: 280px; max-width: 100%; height: 32px; padding: 0 10px; }
.brands-table { overflow-x: auto; }
.brands-table .cc-tb { min-width: 600px; }
.brands-district, .brands-status, .brands-source { width: 104px; }
.brands-action { width: 80px; }
.brands-hit-group { width: 208px; }
.brands-table tbody tr:last-child td { border-bottom: 0; }
.brands-more { margin-top: 12px; }
.brands-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
</style>
