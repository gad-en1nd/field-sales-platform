<template>
  <div class="cc-page fin-page" :class="{ 'with-detail': !!sel, 'sales-fin': !isOps }"><div class="cc-in">
    <header><h1 class="cc-h1"><span class="ib" v-html="ic('cart', 24)" />客户采购</h1>
      <div class="cc-sub">{{ city?.name }}市 {{ per }} 截至 {{ d?.end?.slice(5) ?? "—" }}</div></header>
    <div v-if="err" class="cc-empty" role="alert">{{ err }}</div>
    <div v-else-if="!d" class="cc-empty">正在加载…</div>
    <div v-else-if="!d.end" class="cc-empty">还没有导入对账单</div>
    <!-- 手机（销售、运营共用）：保供预警一行 + 筛选胶囊 + 细线行（金额、单色小柱）；点一行看详情 -->
    <div v-else-if="phone" class="fin-content fin-ph">
      <label class="cc-search fin-ph-search"><span class="search-icon" v-html="ic('search', 16)" /><input v-model="q" placeholder="搜客户" aria-label="搜客户" /></label>
      <div v-if="warnRows.length" class="ph-warn">
        <div class="h"><i class="ph-dot" />保供预警 {{ warnRows.length }} 家<button @click="ff = ff === 'warn' ? '' : 'warn'">{{ ff === "warn" ? "看全部" : `只看这 ${warnRows.length} 家 ›` }}</button></div>
        <div class="n">{{ warnRows.slice(0, 5).map((r) => r.store?.name ?? r.name).join("、") }}{{ warnRows.length > 5 ? " 等" : "" }}</div>
      </div>
      <div class="cc-seg fin-ph-seg">
        <button :class="{ on: !ff }" @click="ff = ''">全部 {{ phBase.length }}</button>
        <button :class="{ on: ff === 'drop' }" @click="ff = ff === 'drop' ? '' : 'drop'">用量下滑</button>
        <button :class="{ on: ff === 'boost' }" @click="ff = ff === 'boost' ? '' : 'boost'">增强</button>
        <button @click="nextSort">按{{ FS.find(([v]) => v === fs)?.[1] }} ▾</button>
      </div>
      <div class="ph-rows">
        <button v-for="r in phRows.slice(0, limit)" :key="r.key" v-memo="[r]" class="ph-row" @click="pick(r.key)">
          <span class="t"><b><i v-if="stOf(r) === 'warn'" class="ph-dot" /> {{ r.store?.name ?? r.name }}</b><span>{{ dn(r) }} · 最近 {{ r.last ? String(r.last).slice(5) : "—" }}</span></span>
          <span class="ph-bars" :class="{ rd: stOf(r) === 'warn' }"><i v-for="(h, i) in monBars(r)" :key="i" :style="{ height: `${h}px` }" /></span>
          <span class="v">{{ yuan(r.amt) }}<small>{{ d.months.length }} 个月</small></span>
        </button>
      </div>
      <div v-if="limit < phRows.length" ref="moreRows" aria-hidden="true" />
      <div v-if="!phRows.length" class="cc-empty">没有符合筛选的客户</div>
    </div>
    <div v-else class="fin-content">
    <div class="fin-toolbar">
      <label class="cc-search"><span class="search-icon" v-html="ic('search', 16)" /><input v-model="q" placeholder="搜索门店、品牌或账本写法" /></label>
      <select class="cc-select" v-model="dist"><option value="">全部区县</option><option v-for="[n, c] in dists" :key="n" :value="n">{{ n }}（{{ c }}）</option></select>
      <span class="cc-seg sm"><button v-for="[v, n] in FF" :key="v" :class="{ on: ff === v }" @click="ff = v">{{ n }}</button></span>
      <span class="cc-seg sm"><button v-for="[v, n] in FS" :key="v" :class="{ on: fs === v }" @click="fs = v">{{ n }}</button></span>
    </div>
    <div class="fin-toolbar">
      <div class="fin-legend cc-sub"><span v-for="(c, k) in FIN_CATS" :key="c"><i :style="{ background: CC[k] }" />{{ c }}</span></div>
      <div class="fin-summary"><span>门店 <b>{{ solo.length + brands.reduce((s, b) => s + b.members.length, 0) }}</b></span><span>连锁品牌 <b>{{ brands.length }}</b></span><span>合计 <b>{{ yuan(tt) }}</b></span>
        <span v-for="(c, k) in FIN_CATS" :key="c">{{ c }} <b>{{ share(cat[k]!, tt) }}</b></span></div>
    </div>
    <FinCharts :rows="chartRows" :months="d.months" :ff="ff" :scope="tab === 'cls' ? '已归类' : '未归类'" @pick="pickSt" />
    <div class="fin-tabs" role="tablist">
      <button role="tab" :aria-selected="tab === 'cls'" :class="{ on: tab === 'cls' }" @click="setTab('cls')">已归类<span class="n">{{ counts.cls }}</span></button>
      <button role="tab" :aria-selected="tab === 'un'" :class="{ on: tab === 'un' }" @click="setTab('un')">未归类<span class="n">{{ counts.un }}</span></button>
    </div>
    <div class="cc-sub fin-tab-note">{{ tab === "cls" ? "已归类：账本客户和门店库里的门店对上了，地图上有定位；连锁账户也放在这里。" : `未归类：对不上地图定位的账本客户，账本照算。${isOps ? "勾选几张可以合并成一张，或者并入一家已归类的门店。" : ""}` }}</div>
    <template v-if="tab === 'un'">
      <div class="fin-grid"><FinCard v-for="r in unRows" :key="r.key" :r="r" :on="sel?.key === r.key" :months="d.months" :end="d.end" :selectable="isOps && r.mergeable" :selected="picked.has(r.key)" @pick="pick" @select="togglePick" /></div>
      <div v-if="!unRows.length" class="cc-empty">没有符合筛选的未归类卡片</div>
      <div v-if="picked.size" class="fin-selbar" role="region" aria-label="合并">已选 {{ picked.size }} 张
        <button class="cc-btn sm" :disabled="picked.size < 2" @click="openDlg('merge')">合并成一张</button>
        <button class="cc-btn sm" @click="openDlg('into')">并入已归类门店</button>
        <button class="cc-btn sm txt" @click="picked.clear()">取消</button></div>
    </template>
    <template v-if="tab === 'cls' && brands.length">
      <div class="fin-section-heading"><h2 class="cc-h2">连锁品牌 <span class="n">{{ brands.length }} 个</span></h2></div>
      <div class="fin-grid">
        <div v-for="b in brands" :key="b.name + b.kind" class="cc-card brand-card">
          <div class="fin-card-heading"><b>{{ b.name }}</b><span class="cc-tag" style="margin:0">{{ b.kind }}</span></div>
          <div class="cc-sub">{{ b.kind === "连锁账户" ? "账户统一采购，落不到具体门店" : `高德上 ${b.stores ?? "—"} 家 已供应 ${b.members.length} 家` }}</div>
          <div class="fin-card-body"><MonthBars :mon="bmon(b)" :months="d.months" /><div class="fin-total">{{ yuan(bcat(b).reduce((s, v) => s + v, 0)) }}<span>{{ b.kind === "连锁账户" ? "账户合计" : "已供应门店合计" }}</span></div></div>
          <div class="brand-cats"><template v-for="(c, k) in FIN_CATS" :key="c"><span class="cat-label"><i :style="{ background: CC[k] }" />{{ c }}</span><span>{{ yuan(bcat(b)[k]!) }}</span><span class="cc-mut">{{ share(bcat(b)[k]!, bt(b)) }}</span></template></div>
          <template v-if="b.kind === '连锁账户'"><button class="cc-btn txt fin-more" @click="pick(b.members[0]!)">看账户明细</button></template>
          <template v-else>
            <button class="cc-btn txt fin-more" @click="toggle(b.name)">{{ open.has(b.name) ? "收起门店" : `展开 ${b.members.length} 家已供应门店` }}</button>
            <div v-if="open.has(b.name)" class="brand-stores"><FinCard v-for="k in b.members" :key="k" :r="byKey[k]!" :on="sel?.key === k" :months="d.months" :end="d.end" @pick="pick" /></div>
          </template>
        </div>
      </div>
    </template>
    <template v-for="[g, rs] in (tab === 'cls' ? groups : [])" :key="g">
      <div class="fin-section-heading"><h2 class="cc-h2">{{ g }}</h2><span class="cc-sub">{{ rs.length }} 家单店  {{ yuan(rs.reduce((s, x) => s + x.amt, 0)) }}</span></div>
      <div class="fin-grid"><FinCard v-for="r in rs" :key="r.key" :r="r" :on="sel?.key === r.key" :months="d.months" :end="d.end" @pick="pick" /></div>
    </template>
    <div v-if="tab === 'cls' && !groups.length" class="cc-empty" style="margin-top:14px">没有符合筛选的单店</div>
  </div>
  </div></div>
  <aside v-if="sel && d" class="cc-drawer fin-detail" :class="{ 'sales-fin-detail': !isOps }" aria-label="门店采购详情">
    <div class="detail-heading"><div><h3>{{ sel.name }}</h3><div class="cc-sub">{{ sel.district || "区县未写" }} {{ sel.acct }}账套</div></div><button class="cc-ibtn" title="关闭" @click="sel = null">✕</button></div>
    <div class="bd">
      <div class="detail-section"><h4>门店</h4><div class="cc-kv">
        <span>高德门店</span><span>{{ sel.store ? `${sel.store.name}${sel.store.auto ? "（自动匹配）" : ""}` : MATCH[sel.match ?? ""] ?? MATCH[""] }}</span>
        <template v-if="sel.alias.length"><span>其他写法</span><span>{{ sel.alias.join("、") }}（已合并）</span></template>
      </div>
      <div v-if="sel.merged.length" class="fin-merged">
        <div class="cc-sub">在这里合并进来的客户</div>
        <div v-for="m in sel.merged" :key="m.id" class="fin-merged-row"><span>{{ m.name }}</span><button v-if="isOps" class="cc-btn sm txt" :disabled="merging" @click="unmerge(m)">拆开</button></div>
      </div><div v-if="sel.store" style="margin-top:10px"><button class="cc-btn sm" @click="router.push(`/${isOps ? 'ops' : 'sales'}/store/${sel.store.code}`)">在地图上看门店详情</button></div></div>
      <div class="detail-section"><h4>逐月供货（元）</h4><div class="detail-table-wrap"><table class="cc-tb"><thead><tr><th>月</th><th v-for="c in FIN_CATS" :key="c" class="r">{{ c }}</th><th class="r">合计</th></tr></thead><tbody>
        <tr v-for="(m, i) in sel.mon" :key="i"><td>{{ +d.months[i]!.slice(5) }} 月</td><td v-for="(v, k) in m" :key="k" class="r">{{ v ? v.toLocaleString() : "—" }}</td><td class="r"><b>{{ m.reduce((a, b) => a + b, 0).toLocaleString() }}</b></td></tr>
        <tr><td><b>合计</b></td><td v-for="(v, k) in sel.cat" :key="k" class="r"><b>{{ v.toLocaleString() }}</b></td><td class="r"><b>{{ sel.amt.toLocaleString() }}</b></td></tr>
        <tr><td class="s2">占比</td><td v-for="(v, k) in sel.cat" :key="k" class="r s2">{{ share(v, sel.amt) }}</td><td /></tr>
      </tbody></table></div>
        <p v-if="sel.refund" class="cc-sub" style="margin:8px 0 0">另有退款售后 {{ yuan(-sel.refund) }}，不计入上表</p></div>
      <div class="detail-section"><h4>订货节奏</h4><div class="cc-kv">
        <span>首单</span><span>{{ sel.first }}</span><span>订货天数</span><span>{{ sel.days }} 天</span>
        <span>平均间隔</span><span>{{ sel.iv != null ? `${sel.iv} 天 / 次` : "订货天数不足，不算" }}</span><span>最后订货</span><span>{{ sel.last }} 距 {{ d.end }} 已 {{ sel.gap }} 天</span>
        <span>月均用奶</span><span>{{ sel.milkBox }} 箱</span><span>状态</span><span v-html="state(sel)" />
      </div></div>
      <div class="detail-section"><h4>走势线索（推测）</h4>
        <div style="display:flex;flex-direction:column;gap:6px">
          <div v-for="([dir, x], i) in sel.clues" :key="i" class="cc-warn clue">{{ dir < 0 ? "↓" : "↑" }} {{ x }}</div>
          <span v-if="!sel.clues.length" class="cc-sub">没有明显特征</span>
        </div>
        <label v-if="isOps" class="cc-sub" style="display:flex;gap:8px;align-items:center;margin-top:10px">核实结果（选填）
          <select class="cc-select" :value="sel.note ?? ''" @change="saveNote(sel, ($event.target as HTMLSelectElement).value)"><option v-for="o in NOTES" :key="o" :value="o">{{ o }}</option></select></label>

        <div v-else-if="sel.note" class="cc-sub">核实结果 {{ sel.note }}</div>
      </div>
    </div>
  </aside>
  <Teleport to="body"><div v-if="dlg && d" class="fin-overlay" @click.self="dlg = null">
    <div class="cc-box fin-dialog" role="dialog" aria-modal="true" :aria-label="dlg === 'merge' ? '合并成一张' : '并入已归类门店'">
      <template v-if="dlg === 'merge'">
        <h2 class="cc-h2">合并成一张</h2>
        <div class="cc-sub">选一个留下的名字，其余 {{ picked.size - 1 }} 张的账本行并过去，原来的写法记在“含账本写法”里，以后再导入也照样并过去。</div>
        <label v-for="r in pickedRows" :key="r.key" class="fin-opt"><input v-model="keep" type="radio" name="keep" :value="r.key" /><span><b>{{ r.name }}</b><br /><span class="cc-sub">{{ r.district || "区县未写" }}  {{ yuan(r.amt) }}</span></span></label>
      </template>
      <template v-else>
        <h2 class="cc-h2">并入已归类门店</h2>
        <div class="cc-sub">选中的 {{ picked.size }} 张并进一家已归类的门店，账本照算，之后跟着这家店的门店走。</div>
        <label class="cc-search fin-dlg-search"><span class="search-icon" v-html="ic('search', 16)" /><input v-model="intoQ" placeholder="搜索已归类的门店或账本写法" aria-label="搜索已归类的门店" /></label>
        <label v-for="r in intoList" :key="r.key" class="fin-opt"><input v-model="keep" type="radio" name="into" :value="r.key" /><span><b>{{ r.store?.name ?? r.name }}</b><br /><span class="cc-sub">{{ r.district || "区县未写" }}  账本写法 {{ r.name }}  {{ yuan(r.amt) }}</span></span></label>
        <div v-if="!intoList.length" class="cc-sub">没有符合的已归类门店</div>
      </template>
      <div class="fin-dlg-ft"><button class="cc-btn txt" @click="dlg = null">取消</button><button class="cc-btn pri" :disabled="!keep || merging" @click="doMerge">{{ merging ? "正在合并…" : "确认合并" }}</button></div>
    </div>
  </div></Teleport>
</template>

<script setup lang="ts">
// 财务信息：每家终端客户买了什么；连锁品牌折叠；点卡片看逐月明细、走势线索、填核实结果
import { clearPhoneCache, phoneGet, usePhone } from "@/phone";
import { computed, reactive, ref, watch, toRaw } from "vue";
import { useRouter } from "vue-router";
import { api } from "@/api/client";
import FinCard, { type FinRow } from "@/components/FinCard.vue";
import FinCharts from "@/components/FinCharts.vue";
import { stOf } from "@/components/finStatus";
import MonthBars from "@/components/MonthBars.vue";
import { city, isOps } from "@/session";
import { FIN_CC, ic, esc, perOf, share, showToast, yuan } from "@/ui";
import { FIN_CATS } from "@shared/tags";

type Brand = { name: string; kind: string; stores: number | null; members: string[] };
type Data = { end: string | null; months: string[]; rows: FinRow[]; brands: Brand[] };
const router = useRouter();
const d = ref<Data | null>(null), err = ref("");
const q = ref(""), dist = ref(""), ff = ref(""), fs = ref("amt"), sel = ref<FinRow | null>(null);
const open = reactive(new Set<string>());
const CC = FIN_CC.map((_, i) => `var(--fin-${i})`);
const FF = [["", "全部"], ["warn", "保供预警"], ["drop", "用量下滑"], ["boost", "增强"], ["stable", "稳定维护"], ["clue", "有线索"]] as [string, string][];
const FS = [["amt", "采购额"], ["last", "最近订货"], ["name", "店名"]] as [string, string][];
const NOTES = ["", "确认停业", "换了供应商", "生意变差", "季节性", "在扩张 / 新开店", "其他"];
const MATCH: Record<string, string> = { 个人: "个人 / 无门店", 找不到: "高德上找不到", 放点: "人工放点（高德无此店）", "": "还没匹配到高德门店" };
const per = computed(() => perOf(d.value?.months ?? []));
const byKey = computed(() => Object.fromEntries((d.value?.rows ?? []).map((r) => [r.key, r])));
const dn = (r: FinRow) => r.district || "区县未写";
// 图只跟区县、搜索、页签走；卡片再按状态筛。状态一家只归一个（stOf）
const hitBase = (r: FinRow) => {
  const s = q.value.trim().toLowerCase();
  return (!dist.value || dn(r) === dist.value) && (!s || (r.name + r.alias.join("") + (r.store?.name ?? "")).toLowerCase().includes(s));
};
const hitStatus = (r: FinRow) => !ff.value || (ff.value === "clue" ? r.clues.length > 0 : stOf(r) === ff.value);
const hit = (r: FinRow) => hitBase(r) && hitStatus(r);
const tab = ref<"cls" | "un">("cls");
const inTab = (r: FinRow) => r.cls === (tab.value === "cls");
const chartRows = computed(() => (d.value?.rows ?? []).filter((r) => inTab(r) && hitBase(r)));
const counts = computed(() => { const rs = (d.value?.rows ?? []).filter(hit); return { cls: rs.filter((r) => r.cls).length, un: rs.filter((r) => !r.cls).length }; });
const unRows = computed(() => (d.value?.rows ?? []).filter((r) => !r.cls && hit(r)).sort(order));
const pickSt = (k: string) => { ff.value = ff.value === k ? "" : k; };
const setTab = (t: "cls" | "un") => { tab.value = t; picked.clear(); };
// 合并（只有运营）：勾选未归类卡片 → 合并成一张 / 并入已归类门店
const picked = reactive(new Set<string>()), dlg = ref<"merge" | "into" | null>(null), keep = ref(""), intoQ = ref(""), merging = ref(false);
const togglePick = (k: string) => (picked.has(k) ? picked.delete(k) : picked.add(k));
const pickedRows = computed(() => [...picked].map((k) => byKey.value[k]).filter((r): r is FinRow => !!r));
const intoList = computed(() => {
  const s = intoQ.value.trim().toLowerCase(), first = pickedRows.value[0];
  return (d.value?.rows ?? []).filter((r) => r.cls && r.mergeable && (!s || (r.name + (r.store?.name ?? "") + r.alias.join("")).toLowerCase().includes(s)))
    .sort((a, b) => Number(dn(b) === dn(first ?? a)) - Number(dn(a) === dn(first ?? a)) || b.amt - a.amt).slice(0, 8);
});
function openDlg(k: "merge" | "into") { dlg.value = k; intoQ.value = ""; keep.value = k === "merge" ? [...pickedRows.value].sort((a, b) => b.amt - a.amt)[0]?.key ?? "" : ""; }
async function reload() {
  clearPhoneCache();
  d.value = await api.get<Data>("/ops/data/fin", { city: city.value!.code });
  if (sel.value) sel.value = byKey.value[sel.value.key] ?? null;
}
async function doMerge() {
  if (!keep.value || merging.value) return;
  merging.value = true;
  const into = keep.value, from = [...picked].filter((k) => k !== into), name = byKey.value[into]?.store?.name ?? byKey.value[into]?.name ?? "";
  try {
    await api.post("/ops/customers/merge", { city: city.value!.code, from, into });
    dlg.value = null; picked.clear(); await reload();
    showToast(esc(`已${tab.value === "un" && byKey.value[into]?.cls ? "并入" : "合并成"}“${name}”`));
  } catch (e) { showToast(esc((e as Error).message)); } finally { merging.value = false; }
}
async function unmerge(m: { id: number; name: string }) {
  merging.value = true;
  try { await api.post(`/ops/customer-merges/${m.id}/undo`, {}); await reload(); showToast(esc(`已拆开“${m.name}”`)); }
  catch (e) { showToast(esc((e as Error).message)); } finally { merging.value = false; }
}
const order = (a: FinRow, b: FinRow) => fs.value === "last" ? String(b.last).localeCompare(String(a.last)) : fs.value === "name" ? a.name.localeCompare(b.name, "zh") : b.amt - a.amt;
const brands = computed(() => (d.value?.brands ?? []).filter((b) => b.members.some((k) => byKey.value[k]?.cls && hit(byKey.value[k]!))));
const solo = computed(() => (d.value?.rows ?? []).filter((r) => r.cls && !r.inBrand && hit(r)).sort(order));
const shown = computed(() => tab.value === "un" ? unRows.value : [...solo.value, ...brands.value.flatMap((b) => b.members.map((k) => byKey.value[k]!).filter(Boolean))]);
const cat = computed(() => [0, 1, 2, 3].map((k) => shown.value.reduce((s, r) => s + r.cat[k]!, 0)));
const tt = computed(() => cat.value.reduce((a, b) => a + b, 0));
const groups = computed(() => {
  const g = new Map<string, FinRow[]>();
  for (const r of solo.value) g.set(dn(r), [...(g.get(dn(r)) ?? []), r]);
  return [...g].sort((a, b) => b[1].reduce((s, x) => s + x.amt, 0) - a[1].reduce((s, x) => s + x.amt, 0));
});
const dists = computed(() => {
  const m = new Map<string, number>();
  for (const r of d.value?.rows ?? []) m.set(dn(r), (m.get(dn(r)) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]);
});
const mem = (b: Brand) => b.members.map((k) => byKey.value[k]!).filter(Boolean);
const bcat = (b: Brand) => [0, 1, 2, 3].map((k) => mem(b).reduce((s, r) => s + r.cat[k]!, 0));
const bt = (b: Brand) => bcat(b).reduce((a, v) => a + v, 0);
const bmon = (b: Brand) => (d.value?.months ?? []).map((_, m) => [0, 1, 2, 3].map((k) => mem(b).reduce((s, r) => s + r.mon[m]![k]!, 0)));
const toggle = (n: string) => (open.has(n) ? open.delete(n) : open.add(n));
const pick = (k: string) => { sel.value = byKey.value[k] ?? null; };
// 手机列表：已归类、未归类一起按筛选排；小柱是逐月合计
const phone = usePhone();
// 分批挂载，筛选排序仍基于全量数据。仅核实备注原地编辑，不参与筛选和排序。
const phBase = computed(() => toRaw(d.value?.rows ?? []).filter(hitBase));
const warnRows = computed(() => phBase.value.filter((r) => stOf(r) === "warn").sort((a, b) => b.amt - a.amt));
const phRows = computed(() => phBase.value.filter(hitStatus).sort(order));
const batch = typeof IntersectionObserver === "undefined" ? Infinity : 32;
const limit = ref(batch), moreRows = ref<HTMLElement>();
watch([q, ff, fs, d], () => { limit.value = batch; });
watch(moreRows, (el, _, onCleanup) => {
  if (!el) return;
  const observer = new IntersectionObserver(([entry]) => {
    if (entry?.isIntersecting) limit.value += batch;
  }, { rootMargin: "500px" });
  observer.observe(el);
  onCleanup(() => observer.disconnect());
}, { flush: "post" });
const monBars = (r: FinRow) => { const t = r.mon.map((m) => m.reduce((a, b) => a + b, 0)), mx = Math.max(...t, 1); return t.map((v) => Math.max(2, Math.round((v / mx) * 26))); };
const nextSort = () => { const i = FS.findIndex(([v]) => v === fs.value); fs.value = FS[(i + 1) % FS.length]![0]; };
const state = (r: FinRow) => r.fl.includes("warn") ? '<span class="cc-tag red">保供预警</span>' : r.fl.includes("drop") ? '<span class="cc-tag org">用量下滑</span>'
  : r.fl.includes("boost") ? '<span class="cc-tag blue">增强</span>' : r.fl.includes("stable") ? "稳定维护" : "订货少，未判断";
async function saveNote(r: FinRow, v: string) {
  if (!isOps.value) return;
  try { await api.put(`/ops/fin-notes/${r.key}`, { note: v || null }); r.note = v || null; clearPhoneCache(); } catch (e) { showToast(esc((e as Error).message)); }
}
watch(() => city.value?.code, async (c, _, onCleanup) => {
  d.value = null; sel.value = null; err.value = ""; open.clear(); picked.clear(); dlg.value = null;
  if (!c) return;
  let current = true;
  onCleanup(() => { current = false; });
  try {
    const data = await phoneGet<Data>("/ops/data/fin", { city: c });
    if (current) d.value = data;
  } catch (e) { if (current) err.value = (e as Error).message; }
}, { immediate: true });
</script>

<style scoped>
.fin-page { overflow-y: auto; min-height: 0; padding: 32px; --fin-0: var(--blue); --fin-1: #6ca2c1; --fin-2: #adcbdd; --fin-3: #ddebf3; }
.fin-page > .cc-in { max-width: none; gap: 16px; }
.fin-page.with-detail { margin-right: 400px; }
.fin-content { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.fin-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; }
.fin-toolbar .cc-search { width: 240px; height: 32px; box-sizing: border-box; }
.fin-toolbar .cc-search input { font-size: 13px; }
.fin-toolbar .cc-select { height: 32px; font-size: 13px; }
.fin-legend { display: flex; flex-wrap: wrap; gap: 12px; }
.fin-legend > span, .cat-label { display: inline-flex; align-items: center; gap: 6px; }
.fin-legend i, .cat-label i { width: 10px; height: 10px; border-radius: 2px; flex: none; }
.fin-summary { display: flex; flex-wrap: wrap; gap: 12px; margin-left: auto; font-size: 13px; color: var(--ink-2); }
.fin-summary b { font-weight: 500; }
.fin-section-heading { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: 8px 0 -8px; }
.fin-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.brand-card { min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.fin-card-heading { display: flex; align-items: baseline; gap: 8px; }
.fin-card-heading b { flex: 1; font-weight: 500; }
.fin-card-body { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; min-height: 60px; margin: 4px 0; }
.fin-total { text-align: right; font-size: 20px; line-height: 28px; font-weight: 600; }
.fin-total > span { display: block; font-size: 13px; line-height: 20px; color: var(--ink-2); font-weight: 400; }
.brand-cats { display: grid; grid-template-columns: 1fr auto 44px; gap: 2px 12px; font-size: 13px; }
.brand-cats > :nth-child(3n + 2), .brand-cats > :nth-child(3n) { text-align: right; }
.cat-label { color: var(--ink-2); }
.brand-stores { display: flex; flex-direction: column; gap: 8px; margin-top: 4px; }
.fin-more { align-self: center; }
.fin-detail { width: 400px; box-sizing: border-box; }
.detail-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 24px 24px 0; }
.detail-heading h3 { margin: 0; font-size: 20px; font-weight: 600; }
.fin-detail .bd { gap: 24px; }
.detail-section { min-width: 0; }
.detail-section h4 { margin: 0 0 8px; font-size: 16px; font-weight: 600; }
.detail-table-wrap { overflow-x: auto; }
.fin-detail .cc-tb { min-width: 350px; font-size: 13px; }
.fin-detail .cc-tb td { white-space: nowrap; }
.fin-detail .cc-kv > :nth-child(even) { overflow-wrap: anywhere; }
.fin-detail .cc-tb td { padding-top: 6px; padding-bottom: 6px; }
.fin-detail .cc-select { height: 32px; font-size: 13px; }
.clue { font-size: 13px; padding: 8px 10px; }
.fin-tabs { display: flex; gap: 20px; border-bottom: 1px solid var(--ln); }
.fin-tabs button { border: 0; background: none; padding: 8px 0 10px; font-size: 15px; color: var(--ink-2); border-bottom: 2px solid transparent; margin-bottom: -1px; cursor: pointer; }
.fin-tabs button.on { color: var(--ink); font-weight: 600; border-color: var(--ink); }
.fin-tabs .n { font-weight: 400; color: var(--ink-3); margin-left: 4px; font-size: 13px; }
.fin-tab-note { margin-top: -6px; font-size: 13px; }
.fin-selbar { position: sticky; bottom: calc(16px + env(safe-area-inset-bottom, 0px)); align-self: center; display: flex; gap: 10px; align-items: center; flex-wrap: wrap; background: var(--ink); color: #fff; border-radius: 10px; padding: 8px 10px 8px 16px; box-shadow: var(--shadow-2); font-size: 13px; z-index: 20; }
.fin-selbar .cc-btn { background: #fff; border-color: #fff; color: var(--ink); }
.fin-selbar .cc-btn.txt { background: transparent; border-color: transparent; color: #d8d6d1; }
.fin-merged { margin-top: 12px; display: flex; flex-direction: column; gap: 4px; }
.fin-merged-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 14px; }
.fin-overlay { position: fixed; z-index: 1400; inset: 0; background: var(--ln-2); display: grid; place-items: center; padding: 20px 12px; }
.fin-dialog { box-sizing: border-box; width: min(520px, 100%); max-height: calc(100vh - 40px); max-height: calc(100dvh - 40px); overflow-y: auto; padding: 24px; box-shadow: var(--shadow-2); display: flex; flex-direction: column; gap: 10px; }
.fin-dialog .cc-h2 { margin: 0; }
.fin-opt { display: flex; gap: 10px; align-items: flex-start; padding: 8px 10px; border: 1px solid var(--ln); border-radius: 8px; cursor: pointer; }
.fin-opt input { margin-top: 3px; accent-color: var(--ink); }
.fin-dlg-search { width: 100%; height: 36px; box-sizing: border-box; }
.fin-dlg-ft { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }
@media (max-width: 1199px) { .fin-page { padding: 24px; } .fin-page.with-detail .fin-grid { grid-template-columns: minmax(0, 1fr); } .fin-grid { grid-template-columns: repeat(auto-fit, minmax(min(270px, 100%), 1fr)); } }
@media (max-width: 767px) {
  .sales-fin { padding: 16px; }
  .fin-page header { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .fin-page header .cc-h1 { font-size: 24px; line-height: 30px; }
  .fin-page header .ib { display: none; }
  .fin-ph { gap: 14px; }
  .fin-ph-search { width: 100%; height: 44px; border-radius: 22px; box-sizing: border-box; }
  .fin-ph-search input { font-size: 16px; }
  .fin-ph-seg { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; }
  .fin-ph-seg::-webkit-scrollbar { display: none; }
  .fin-ph-seg button { flex: none; }
  .fin-ph .ph-row .t b { display: flex; align-items: center; gap: 6px; }
  /* 手机（销售、运营都用）：详情整屏、搜索占满一行、输入 16px 防 iOS 放大 */
  .fin-page.with-detail { margin-right: 0; }
  .fin-detail { left: 0; width: 100%; bottom: calc(var(--tab-h) + env(safe-area-inset-bottom)); border-left: 0; }
  .fin-toolbar .cc-search { flex: 1 1 100%; width: 100%; height: 40px; }
  .fin-toolbar .cc-search input, .fin-toolbar .cc-select, .fin-detail .cc-select { font-size: 16px; height: 40px; }
}
</style>
