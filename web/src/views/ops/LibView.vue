<template>
  <div class="cc-page lib-page"><div class="cc-in">
    <header class="cc-hd"><div><h1 class="cc-h1"><span class="ib" v-html="ic('store', 24)" />全市门店</h1><div class="cc-sub">{{ city?.name }}市 {{ all.length.toLocaleString() }} 家门店</div></div>
      <span class="sp" /><button v-if="pick.size" class="cc-btn txt" @click="pick.clear()">清除 {{ pick.size }} 个标签</button>
    </header>
    <div v-if="err" class="cc-empty" role="alert">{{ err }}</div>
    <div v-else-if="!d" class="cc-empty">正在加载…</div>
    <div v-else class="lib-layout">
      <aside class="lib-facets" aria-label="门店筛选">
        <section v-for="[g, ks] in groups" :key="g">
          <h2 class="facet-heading">{{ g }}</h2>
          <button v-for="t in ks" :key="t.k" class="facet-option" :class="{ on: pick.has(t.k) }" :aria-pressed="pick.has(t.k)" :disabled="off(t)" @click="tog(t.k)"><i aria-hidden="true">{{ pick.has(t.k) ? '✓' : '' }}</i><span>{{ t.k === "biz_coffee" ? "咖啡馆" : t.label.replaceAll("·", " ") }}</span><em>{{ off(t) ? "—" : count(t.k) }}</em></button>
        </section>
      </aside>
      <section class="lib-results">
        <div class="lib-toolbar">
          <label class="cc-search"><span v-html="ic('search')" /><input v-model="q" aria-label="搜索门店或地址" placeholder="搜索门店或地址" /></label>
          <select v-model="dist" class="cc-select" aria-label="区县"><option value="">全部区县</option><option v-for="[n, c] in dists" :key="n" :value="n">{{ n }}（{{ c }}）</option></select>
          <span class="result-count cc-sub">{{ bgs ? `${bgs.length} 个品牌 ${list.length} 家 已合作的品牌排前面` : `${list.length.toLocaleString()} 家 已合作的排前面` }}</span>
        </div>
        <template v-if="bgs">
          <details v-for="g in bgs.slice(0, bn)" :key="g.key" class="lib-brand" :open="openB.has(g.key)" @toggle="onTog(g.key, $event)">
            <summary><b>{{ g.name }}</b><span class="cc-tag">{{ city?.name }} {{ g.n }} 家</span><span class="cc-tag" :class="g.k ? 'grn' : ''">{{ g.k ? `已合作 ${g.k} 家` : "未合作" }}</span>
              <span class="lib-penetration">渗透率 {{ pct(g.k / g.n) }}<i><em :style="{ width: `${(g.k / g.n) * 100}%` }" /></i></span>
              <span v-if="g.j" class="cc-tag gry">曾经合作 {{ g.j }} 家</span><span class="cc-sub">{{ g.ds.slice(0, 3).join("、") }}{{ g.ds.length > 3 ? `等 ${g.ds.length} 个区县` : "" }}</span>
              <span v-if="g.list.length < g.n" class="cc-sub">符合当前标签 {{ g.list.length }} 家</span></summary>
            <LibTable v-if="openB.has(g.key)" :list="g.list" @open="open" @plan="plan" />
          </details>
          <div v-if="!bgs.length" class="cc-empty">没有符合条件的门店</div>
          <button v-if="bgs.length > bn" class="cc-btn txt lib-more" @click="bn += 30">再显示 30 个品牌</button>
        </template>
        <template v-else>
          <LibTable :list="list.slice(0, n)" @open="open" @plan="plan" />
          <button v-if="list.length > n" class="cc-btn txt lib-more" @click="n += 80">再显示 {{ Math.min(80, list.length - n) }} 家（共 {{ list.length.toLocaleString() }} 家）</button>
        </template>
      </section>
    </div>
  </div></div>
</template>

<script setup lang="ts">
import { addToPlan } from "@/planAdd";
import { showToast } from "@/ui";
// 门店标签库：勾选标签取交集；勾“本地多店”按品牌组折叠看渗透率
import { computed, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { api } from "@/api/client";
import LibTable, { type LibStore } from "@/components/LibTable.vue";
import { city } from "@/session";
import { ic, pct } from "@/ui";
import { LIB_TAGS } from "@shared/tags";

type Data = { month: string | null; newOpenReady: boolean; stores: LibStore[]; brands: { id: number; name: string }[] };
const router = useRouter();
const d = ref<Data | null>(null), err = ref("");
const pick = reactive(new Set<string>()), openB = reactive(new Set<string>());
const q = ref(""), dist = ref(""), n = ref(80), bn = ref(30);
const off = (t: (typeof LIB_TAGS)[number]) => t.src === "todo" || (t.k === "new_open" && !d.value?.newOpenReady);
const groups = computed(() => { const g = new Map<string, typeof LIB_TAGS>(); for (const t of LIB_TAGS) g.set(t.group, [...(g.get(t.group) ?? []), t]); return [...g]; });
const all = computed(() => d.value?.stores ?? []);
const coopN = (s: LibStore) => s.tags.some((k) => k.startsWith("coop_") && k !== "coop_brand") ? 1 : 0;
const list = computed(() => {
  const s = q.value.trim().toLowerCase();
  return all.value.filter((x) => (!dist.value || x.district === dist.value) && [...pick].every((k) => x.tags.includes(k)) && (!s || (x.name + x.address).toLowerCase().includes(s)))
    .sort((a, b) => coopN(b) - coopN(a));
});
const count = (k: string) => list.value.filter((s) => s.tags.includes(k)).length;
const dists = computed(() => { const m = new Map<string, number>(); for (const s of all.value) if (s.district) m.set(s.district, (m.get(s.district) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); });
const tog = (k: string) => (pick.has(k) ? pick.delete(k) : pick.add(k));
const onTog = (k: string, e: Event) => ((e.target as HTMLDetailsElement).open ? openB.add(k) : openB.delete(k));
const open = (code: string) => router.push(`/ops/store/${code}`);
// 品牌组：只在勾了“本地多店”时折叠；没归到品牌组的本地多店放最后
const bgs = computed(() => {
  if (!pick.has("local_brand") || !d.value) return null;
  const ids = new Set(list.value.map((s) => s.code)), names = new Map(d.value.brands.map((b) => [b.id, b.name]));
  const by = new Map<string, LibStore[]>();
  for (const s of all.value.filter((x) => x.tags.includes("local_brand"))) { const k = s.brand != null ? String(s.brand) : "other"; by.set(k, [...(by.get(k) ?? []), s]); }
  return [...by].map(([key, ms]) => ({
    key, name: key === "other" ? "未归到品牌" : names.get(+key) ?? "（未命名品牌）", n: ms.length, list: ms.filter((s) => ids.has(s.code)),
    k: ms.filter((s) => coopN(s)).length, j: ms.filter((s) => s.tags.includes("past_coop")).length, ds: [...new Set(ms.map((s) => s.district ?? "—"))],
  })).filter((g) => g.list.length).sort((a, b) => +(a.key === "other") - +(b.key === "other") || b.k - a.k || b.n - a.n || a.name.localeCompare(b.name, "zh-CN"));
});
watch([() => [...pick].join(), q, dist], () => { n.value = 80; bn.value = 30; });
watch(() => city.value?.code, async (c) => {
  if (!c) return;
  try { d.value = await api.get<Data>("/ops/data/lib", { city: c }); } catch (e) { err.value = (e as Error).message; }
}, { immediate: true });

async function plan(s: LibStore) {
  try {
    const st = await api.get<{ owner: { code: string } | null }>(`/stores/${s.code}`, { city: city.value!.code });
    if (!st.owner) return showToast("这家店所在区县还没有负责销售，请先在片区里指派");
    await addToPlan(s.code, st.owner.code, s.name);
  } catch (e) { showToast((e as Error).message); }
}
</script>

<style scoped>
.lib-page { overflow-y: auto; min-height: 0; padding: 32px; }
.lib-page > .cc-in { max-width: none; gap: 16px; }
.lib-layout { display: grid; grid-template-columns: 216px minmax(0, 1fr); gap: 24px; align-items: start; }
.lib-facets { display: flex; flex-direction: column; gap: 12px; }
.facet-heading { margin: 8px 0 4px; color: var(--ink-2); font-size: 13px; font-weight: 500; }
.facet-option { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 28px; padding: 0; border: 0; background: transparent; color: var(--ink); text-align: left; font: inherit; }
.facet-option i { display: grid; place-items: center; flex: none; width: 14px; height: 14px; border: 1px solid var(--ln-2); border-radius: 3px; font-size: 11px; font-style: normal; }
.facet-option.on i { background: var(--blue-bg); border-color: var(--blue); }
.facet-option:disabled { opacity: .45; cursor: not-allowed; }
.facet-option em { margin-left: auto; font-style: normal; font-size: 13px; color: var(--ink-2); }
.lib-results { min-width: 0; }
.lib-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
.lib-toolbar .cc-search { width: 302px; height: 36px; max-width: 100%; box-sizing: border-box; }
.result-count { margin-left: auto; }
.lib-brand { border-bottom: 1px solid var(--ln); padding: 12px 0; }
.lib-brand summary { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; cursor: pointer; }
.lib-penetration { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: var(--ink-2); }
.lib-penetration i { width: 64px; height: 4px; background: var(--sel); }
.lib-penetration em { display: block; height: 100%; background: var(--blue); }
.lib-more { display: flex; margin: 24px auto 0; }
@media (max-width: 1199px) { .lib-page { padding: 24px; } .lib-layout { grid-template-columns: 190px minmax(0, 1fr); gap: 16px; } }
</style>
