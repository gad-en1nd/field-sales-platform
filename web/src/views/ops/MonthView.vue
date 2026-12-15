<template>
  <div class="cc-page month-page"><div class="cc-in">
  <div class="cc-hd">
    <div><h1 class="cc-h1"><span class="ib" v-html="ic('refresh', 24)" />月度更新</h1>
      <div class="cc-sub month-subtitle"><span>{{ monthTxt(data?.update?.month ?? data?.month) }}</span><span v-if="data?.ledgerEnd">账本截止 {{ data.ledgerEnd }}</span></div></div>
    <span class="sp" />
    <span v-if="data && data.months.length > 1" class="cc-seg sm">
      <button v-for="m in data.months" :key="m" :class="{ on: (data.update?.month ?? data.month) === m }" @click="pickMonth(m)">{{ monthTxt(m) }}</button>
    </span>
  </div>
  <div v-if="err" class="cc-empty"><ReqMsg :text="err" /></div>
  <div v-else-if="!data" class="cc-empty">正在加载…</div>
  <div v-else class="month-content">
    <div class="cc-box"><div class="month-stepper">
      <div v-for="(s, i) in steps" :key="s.n" class="month-step" :class="{ done: s.s > 0, cur: s.s === 0 }">
        <div class="month-step-number">{{ s.s > 0 ? "✓" : i + 1 }}</div><div class="month-step-title">{{ s.n }}</div><div class="month-step-description"><ReqMsg :text="s.d" /></div>
      </div>
    </div></div>

    <div v-if="msg" class="cc-empty" role="status"><ReqMsg :text="msg" /></div>
    <div v-if="isCur" class="month-section">
      <div class="cc-sechd"><h2 class="cc-h2">本月操作</h2></div>
      <div class="cc-box month-operations">
        <div class="month-operation">
          <b>上传上月对账单</b>
          <div class="cc-sub">文件名里要有月份，如“2025年11月_示例账单.xlsx”。导入后自动对门店、重算账本标签和信号</div>
          <div class="month-operation-row">
            <label class="cc-btn month-upload" :class="{ disabled: busy }"><input type="file" accept=".xlsx" hidden :disabled="busy" @change="upload" /><span v-html="ic('upload')" />{{ uploading ? "正在导入…" : "选择对账单" }}</label>
            <span v-if="S.ledger" class="cc-sub"><ReqMsg :text="ledgerTxt(S.ledger)" /></span>
          </div>
        </div>
        <div class="month-operation">
          <b>门店库</b>
          <div class="cc-sub">门店库每月由后台自动重采、比对，运营这边不用操作。换招牌、搬家这类位置对得上的变化会自动接上。</div>
          <div class="cc-sub" :class="{ 'month-interrupted': S.collect?.status === '中断' || S.collect?.status === '出错' || S.compare?.status === '出错' }"><ReqMsg :text="libTxt" /></div>
        </div>
      </div>
    </div>

    <div class="month-section">
      <div class="cc-sechd"><h2 class="cc-h2">自动通过</h2><span class="cc-sub">位置或店名对得上的，系统直接对上门店，账本照算；点开可以抽查，错了可撤销</span></div>
      <div class="month-auto-stats">
        <button v-for="k in AUTO_KEYS" :key="k" class="cc-stat month-auto-stat" :class="{ on: autoOpen === k }" @click="autoOpen = k">
          <span class="k">{{ AUTO[k].n }}</span><span class="v">{{ k === "old" ? data.oldCustomers : autoRows(k).length }}</span><span class="d">{{ AUTO[k].d }}</span>
        </button>
      </div>
      <div class="month-table-scroll"><table class="cc-tb month-table">
        <thead><tr><th>账本写法</th><th>对上的门店</th><th>区县</th><th>依据</th><th /></tr></thead>
        <tbody>
          <tr v-if="autoOpen === 'old'"><td colspan="5" class="cc-empty">上月已对上门店、门店还在营的 {{ data.oldCustomers }} 家照旧，不列明细；在“客户采购”里能看到每一家</td></tr>
          <template v-else>
            <tr v-for="x in autoRows(autoOpen)" :key="x.id">
              <td class="b">{{ x.customer }}</td>
              <td><a v-if="aStore(x)" class="month-link" @click="open(aStore(x)!.code)">{{ aStore(x)!.name }}</a></td>
              <td class="nw">{{ aStore(x)?.district ?? x.customerDistrict ?? "—" }}</td>
              <td class="cc-sub month-wrap">{{ x.after?.how }}</td>
              <td class="nw r"><button class="cc-btn sm txt" :disabled="busy" @click="act(`/ops/changes/${x.id}/undo`, {}, `已撤销，${x.customer} 转到人工处理`)">撤销</button></td>
            </tr>
            <tr v-if="!autoRows(autoOpen).length"><td colspan="5" class="cc-empty">{{ data.update ? "这一类没有" : "本月还没导入对账单" }}</td></tr>
          </template>
        </tbody>
      </table></div>
    </div>

    <div class="month-section">
      <div class="cc-sechd"><h2 class="cc-h2">人工处理</h2><span class="cc-sub">{{ manual.length ? `${manual.length} 家位置和店名都对不上` : "没有要人工处理的" }}</span></div>
      <div class="month-table-scroll"><table class="cc-tb month-table">
        <thead><tr><th>账本写法</th><th>收货区县</th><th class="r">{{ lastMonthTxt }}采购</th><th>为什么没对上</th><th /></tr></thead>
        <tbody>
          <tr v-for="x in manual" :key="x.id">
            <td class="b">{{ x.customer }}</td>
            <td class="nw">{{ shipTxt(x) }}<span v-if="outsideShip(x)" class="cc-tag gry month-inlib">外地</span></td>
            <td class="r nw">{{ x.lastAmt != null ? yuan(x.lastAmt) : "—" }}</td>
            <td class="month-wrap">
              {{ x.after?.why || "没对上门店" }}
              <div v-if="panel === x.id" class="month-amap">
                <template v-if="cands(x).length">
                  <div class="cc-sub">门店库里相近的：</div>
                  <label v-for="c in cands(x)" :key="c.code" class="month-cand"><input v-model="pickLib" type="radio" :name="`lib${x.id}`" :value="c.code" @change="pickPoi = ''" />
                    <span><span class="b">{{ c.name }}</span><br /><span class="cc-sub">{{ c.district ?? "" }} {{ c.address || "" }}{{ c.visited ? `  近期拜访过${c.result ? `，结果“${resultText(c.result)}”` : ""}` : "" }}</span></span></label>
                </template>
                <div class="month-operation-row">
                  <label class="month-field"><span class="cc-sub">店名</span><input v-model="kw" class="cc-input month-kw" aria-label="高德搜索关键词" maxlength="40" @keydown.enter="search(x)" /></label>
                  <label class="month-field"><span class="cc-sub">区域</span><input v-model="area" class="cc-input month-area" aria-label="高德搜索区域" maxlength="30" placeholder="如 邻川市新河区" @keydown.enter="search(x)" /></label>
                  <button class="cc-btn sm" :disabled="busy || !kw.trim()" @click="search(x)">{{ searching ? "正在搜…" : "高德搜索" }}</button>
                </div>
                <div v-if="searchErr" class="cc-sub month-interrupted" role="alert"><ReqMsg :text="searchErr" /></div>
                <div v-if="!res" class="cc-sub">按账本预填了店名和收货区域，可以改：店名去掉人名、加路名；区域写城市（如“邻川市”）或城市加区县（如“邻川市新河区”，同区县的排前面）。搜一次用 1 次高德调用，同样的店名和区域再搜不重复扣</div>
                <template v-else-if="res.pois.length">
                  <div class="cc-sub">高德找到 {{ res.pois.length }} 家，选对的那家：</div>
                  <label v-for="p in res.pois" :key="p.id" class="month-cand"><input v-model="pickPoi" type="radio" :name="`poi${x.id}`" :value="p.id" @change="pickLib = ''" />
                    <span><span class="b">{{ p.name }}</span><span v-if="p.store" class="cc-tag gry month-inlib">已在门店库</span><span v-else-if="p.outside" class="cc-tag gry month-inlib">外地 · 入库后不上地图、不排计划</span><br /><span class="cc-sub">{{ p.district ?? "" }} {{ p.address }}</span></span></label>
                </template>
                <div v-else class="cc-sub">高德上没找到。可以换个关键词再搜，或者放入未归类</div>
                <div class="month-operation-row">
                  <button class="cc-btn sm pri" :disabled="busy || (!pickLib && !pickPoi)" @click="confirmPick(x)">{{ confirmTxt }}</button>
                  <button class="cc-btn sm txt" @click="closePanel">收起</button>
                  <span class="cc-sub">新入库的店会出现在全市门店和地图上，账本照算</span>
                </div>
              </div>
            </td>
            <td class="nw month-actions">
              <button v-if="panel !== x.id" class="cc-btn sm" :disabled="busy" @click="openPanel(x)">高德搜索</button>
              <button class="cc-btn sm txt" :disabled="busy" @click="act(`/ops/changes/${x.id}/unclassify`, {}, `已放入客户采购的“未归类”`)">放入未归类</button>
            </td>
          </tr>
          <tr v-if="!manual.length"><td colspan="5" class="cc-empty">{{ data.update ? "本月都处理完了，标签和信号已重算" : "本月还没导入对账单" }}</td></tr>
        </tbody>
      </table></div>
    </div>

    <div v-if="legacy.length" class="month-section">
      <div class="cc-sechd"><h2 class="cc-h2">以前留下的待确认</h2><span class="cc-sub">需要人工确认的旧变化；新的门店库变化会自动生效</span></div>
      <div class="month-table-scroll"><table class="cc-tb month-table">
        <thead><tr><th>类型</th><th>门店</th><th>说明</th><th /></tr></thead>
        <tbody>
          <tr v-for="x in legacy" :key="x.id">
            <td class="nw"><span class="cc-tag">{{ x.kind }}</span></td>
            <td class="b"><a v-if="x.store" class="month-link" @click="open(x.store.code)">{{ x.store.name }}</a></td>
            <td class="month-wrap">{{ legacyTxt(x) }}</td>
            <td class="nw"><button class="cc-btn sm" :disabled="busy" @click="act(`/ops/changes/${x.id}/confirm`)">确认</button> <button class="cc-btn sm" :disabled="busy" @click="act(`/ops/changes/${x.id}/reject`)">驳回</button></td>
          </tr>
        </tbody>
      </table></div>
    </div>

    <div class="month-section">
      <div class="cc-sechd"><h2 class="cc-h2">本月处理记录</h2><span class="cc-sub">{{ records.length }} 条</span></div>
      <div class="month-table-scroll"><table class="cc-tb month-table">
        <thead><tr><th>时间</th><th>账本写法</th><th>处理</th><th>结果</th><th /></tr></thead>
        <tbody>
          <tr v-for="r in records" :key="r.id">
            <td class="nw cc-sub">{{ r.at }}</td>
            <td class="b">{{ r.name }}</td>
            <td class="nw"><span class="cc-tag" :class="r.cls">{{ r.kind }}</span></td>
            <td class="month-wrap">{{ r.what }}</td>
            <td class="nw r"><button v-if="r.undo" class="cc-btn sm txt" :disabled="busy" @click="act(r.undo, {}, `已撤销，${r.name} 回到人工处理`)">撤销</button></td>
          </tr>
          <tr v-if="!records.length"><td colspan="5" class="cc-empty">还没有人工处理过的</td></tr>
        </tbody>
      </table></div>
    </div>
  </div>
  </div></div>
</template>

<script setup lang="ts">
// 月度更新：运营只上传对账单；门店库由后台重采比对。新客户自动通过的可抽查、撤销；
// 对不上的人工处理：门店库里相近的直接选，或高德搜一家（入门店库并通过），或放入未归类；本月处理记录可撤销。
import { computed, onBeforeUnmount, ref, watch } from "vue";
import ReqMsg from "@/components/ReqMsg.vue";
import { useRouter } from "vue-router";
import { api, ApiError } from "@/api/client";
import { city, loadBadges } from "@/session";
import { ic, showToast, yuan } from "@/ui";
import { RESULTS, type ResultKey } from "@shared/visit";

type Step = { status: string; at?: string; requestId?: string; error?: string; stop?: string; [k: string]: unknown };
type Cand = { code: string; name: string; address: string; district?: string | null; visited: boolean; result: string | null };
type Row = {
  id: number; kind: string; status: string; before: Record<string, unknown> | null; after: Record<string, any> | null; confirmedAt: string | null;
  store: { code: string; name: string; district: string | null; status: string } | null; customer: string | null;
  customerDistrict: string | null; customerCity: string | null; lastAmt: number | null;
};
type Data = {
  month: string; months: string[]; ledgerEnd: string | null; oldCustomers: number;
  update: { id: number; month: string; steps: Record<string, Step>; amapCalls: number; running: boolean } | null;
  pending: Row[]; done: Row[];
};
type Poi = { id: string; name: string; address: string; district: string | null; outside: string | null; store: { code: string; name: string } | null };

const router = useRouter();
const data = ref<Data | null>(null), err = ref(""), msg = ref("");
const month = ref<string | undefined>(), uploading = ref(false), acting = ref(false), searching = ref(false), searchErr = ref("");
const autoOpen = ref<"old" | "位置" | "模糊">("位置");
const panel = ref<number | null>(null), kw = ref(""), area = ref(""), res = ref<{ keyword: string; region: string; pois: Poi[] } | null>(null), pickPoi = ref(""), pickLib = ref("");
const S = computed(() => data.value?.update?.steps ?? {});
const isCur = computed(() => !!data.value && (data.value.update?.month ?? data.value.month) === data.value.month);
const busy = computed(() => uploading.value || acting.value || searching.value);

const AUTO = { old: { n: "老客户照旧", d: "上月已对上门店，门店还在" }, 位置: { n: "新客户 · 位置对上", d: "店名一致，收货区县只有这一家" }, 模糊: { n: "新客户 · 模糊匹配", d: "店名相近，收货区县只有这一家" } } as const;
const AUTO_KEYS = ["old", "位置", "模糊"] as const;
const monthTxt = (m?: string) => (m ? `${Number(m.slice(5, 7))} 月` : "");
const lastMonthTxt = computed(() => data.value?.ledgerEnd ? `${Number(data.value.ledgerEnd.slice(5, 7))} 月` : "上月");
const resultText = (r: string) => (RESULTS[r as ResultKey] ?? r).replaceAll(" · ", " ");
const cands = (x: Row) => ((x.after?.candidates as Cand[] | undefined) ?? []);
const aStore = (x: Row) => x.after?.store as Cand | undefined;
const withRequestId = (message: string, id?: string) => id ? `${message}（编号 ${id}）` : message;
const errorText = (e: unknown) => withRequestId((e as Error).message, e instanceof ApiError ? e.requestId : undefined);
const stepError = (s: Step) => withRequestId(s.error ?? s.stop ?? s.status, s.requestId);
const open = (code: string) => router.push(`/ops/store/${code}`);
const md = (iso?: string | null) => iso ? new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso)).replace("/", "-") : "";

const newCust = computed(() => (data.value?.done ?? []).filter((x) => x.kind === "新客户"));
const autoRows = (k: "old" | "位置" | "模糊") => newCust.value.filter((x) => x.status === "无需" && x.after?.auto === k);
const manual = computed(() => (data.value?.pending ?? []).filter((x) => x.kind === "新客户").sort((a, b) => (b.lastAmt ?? 0) - (a.lastAmt ?? 0)));
// 收货在外地：搜索限在收货城市，入库的店标“外地”
const outsideShip = (x: Row) => !!x.customerCity && x.customerCity.replace(/市$/, "") !== city.value?.name;
const shipTxt = (x: Row) => outsideShip(x) ? `${x.customerCity}${x.customerDistrict && x.customerDistrict !== x.customerCity ? x.customerDistrict : ""}` : x.customerDistrict || "没写";
const legacy = computed(() => (data.value?.pending ?? []).filter((x) => x.kind !== "新客户"));
const records = computed(() => newCust.value.filter((x) => x.status === "已确认" || (x.status === "已驳回" && (x.after?.unclassified || x.after?.merged)))
  .sort((a, b) => String(b.confirmedAt).localeCompare(String(a.confirmedAt))).map((x) => {
    const a = x.after ?? {}, name = x.customer ?? String(a.customer ?? "—");
    if (x.status === "已确认") {
      const st = (a.chosen?.store && (cands(x).find((c) => c.code === a.chosen.store)?.name ?? a.poi?.name)) || x.store?.name || a.chosen?.store || "门店";
      return { id: x.id, at: md(x.confirmedAt), name, kind: a.via === "高德" ? "高德人工匹配" : "门店库人工匹配", cls: "blue",
        what: a.via === "高德" ? `${a.created ? (a.outsideCity ? `入门店库（外地 · ${a.outsideCity}）：` : "入门店库：") : "对上库里的："}${a.poi?.name ?? st}，账本照算` : `对上「${st}」，账本照算`, undo: `/ops/changes/${x.id}/undo` };
    }
    if (a.merged) return { id: x.id, at: md(x.confirmedAt), name, kind: "已合并", cls: "gry", what: `在客户采购里并入「${a.merged.name}」`, undo: "" };
    return { id: x.id, at: md(x.confirmedAt), name, kind: "放入未归类", cls: "gry", what: "去客户采购 · 未归类，账本照算", undo: `/ops/changes/${x.id}/undo` };
  }));
const confirmTxt = computed(() => {
  if (pickLib.value) return "确认，对上这家并通过";
  const p = res.value?.pois.find((x) => x.id === pickPoi.value);
  return p?.store ? "确认，对上这家并通过" : "确认，入门店库并通过";
});

let timer: ReturnType<typeof setTimeout> | undefined;
async function load() {
  if (!city.value) return;
  try {
    data.value = await api.get<Data>("/ops/month-update", { city: city.value!.code, month: month.value });
    err.value = "";
  } catch (e) { err.value = errorText(e); }
  clearTimeout(timer);
  if (data.value?.update?.running) timer = setTimeout(load, 5000); // 门店库在后台更新，页面轮询状态
}
onBeforeUnmount(() => clearTimeout(timer));
function pickMonth(m: string) { month.value = m === data.value?.month ? undefined : m; closePanel(); void load(); }
watch(() => city.value?.code, () => { closePanel(); void load(); }, { immediate: true });

async function act(path: string, body: unknown = {}, ok?: string) {
  acting.value = true; msg.value = "";
  try { await api.post(path, body); closePanel(); await load(); void loadBadges(); if (ok) showToast(ok); } catch (e) { msg.value = errorText(e); } finally { acting.value = false; }
}
// 搜索区域预填：外地按收货城市 + 区县，本城按“示例市” + 收货区县；运营可以改
const areaOf = (x: Row) => outsideShip(x) ? shipTxt(x) : `${city.value?.name ?? ""}市${x.customerDistrict && x.customerDistrict !== `${city.value?.name}市` ? x.customerDistrict : ""}`;
function openPanel(x: Row) { panel.value = x.id; kw.value = String(x.customer ?? "").replace(/[（(].*$/, "").slice(0, 40); area.value = areaOf(x); res.value = null; searchErr.value = ""; pickPoi.value = ""; pickLib.value = ""; }
function closePanel() { panel.value = null; res.value = null; searchErr.value = ""; pickPoi.value = ""; pickLib.value = ""; }
async function search(x: Row) {
  if (!kw.value.trim() || busy.value) return;
  searching.value = true; searchErr.value = "";
  try { res.value = await api.post<{ keyword: string; region: string; pois: Poi[] }>(`/ops/changes/${x.id}/amap`, { keyword: kw.value.trim(), region: area.value.trim() || undefined }); pickPoi.value = ""; }
  catch (e) { searchErr.value = errorText(e); } finally { searching.value = false; }
}
async function confirmPick(x: Row) {
  if (pickLib.value) return act(`/ops/changes/${x.id}/confirm`, { store: pickLib.value }, "已对上门店并通过");
  const p = res.value?.pois.find((y) => y.id === pickPoi.value);
  if (!p || !res.value) return;
  await act(`/ops/changes/${x.id}/amap-confirm`, { keyword: res.value.keyword, region: res.value.region, poi: p.id }, p.store ? `已对上「${p.store.name}」并通过` : `已入门店库并通过：${p.name}`);
}
function upload(ev: Event) {
  const input = ev.target as HTMLInputElement, file = input.files?.[0];
  input.value = "";
  if (!file) return;
  uploading.value = true; msg.value = "";
  const rd = new FileReader();
  rd.onload = async () => {
    try {
      const base64 = String(rd.result).replace(/^data:[^,]*,/, "");
      const r = await api.post<{ rows: number; newCustomers: number; autoMatched: number }>("/ops/month-update/ledger", { city: city.value!.code, fileName: file.name, base64 });
      void loadBadges();
      msg.value = `已导入 ${file.name}：${r.rows} 行；新客户自动通过 ${r.autoMatched} 家${r.newCustomers ? `，${r.newCustomers} 家要人工处理` : ""}`;
      await load();
    } catch (e) { msg.value = errorText(e); } finally { uploading.value = false; }
  };
  rd.onerror = () => { msg.value = "读取文件失败"; uploading.value = false; };
  rd.readAsDataURL(file);
}

// 五步：s>0 已完成，0 当前，-1 未到
const steps = computed(() => {
  const s = S.value, left = manual.value.length + legacy.value.length, ledger = s.ledger?.status === "已完成";
  const autoN = autoRows("位置").length + autoRows("模糊").length;
  const list = [
    { k: "ledger", n: "导入上月对账单", d: s.ledger ? (ledger ? `${s.ledger.rows} 行` : s.ledger.status) : "待上传", s: ledger ? 1 : 0 },
    { k: "match", n: "自动匹配", d: s.match ? `老客户 ${data.value?.oldCustomers ?? 0} 家照旧，新客户自动通过 ${autoN} 家` : "导入后自动对", s: s.match ? 1 : -1 },
    { k: "manual", n: "人工处理", d: !s.match ? "—" : left ? `${left} 家待处理` : "已处理完", s: !s.match ? -1 : left ? 0 : 1 },
    { k: "tags", n: "重算标签和信号", d: !s.tags ? "导入后自动" : left ? "处理完自动重算" : "已重算", s: !s.tags || left ? -1 : 1 },
    { k: "plan", n: "影响计划", d: !s.tags || left ? "—" : "下周计划按新信号生成", s: !s.tags || left ? -1 : 1 },
  ];
  return list.map((item) => {
    const step = s[item.k];
    return step && (step.error || step.stop) ? { ...item, d: stepError(step) } : item;
  });
});
const ledgerTxt = (x: Step) => x.status === "已完成" ? `已导入 ${x.file}（${x.rows} 行）` : x.status === "出错" ? stepError(x) : `${x.status} ${x.file ?? ""}`;
const libTxt = computed(() => {
  const c = S.value.collect, cmp = S.value.compare;
  if (!c) return S.value.ledger ? "等后台开始更新" : "导入对账单后，后台自动更新本月门店库";
  if (c.status === "采集中") return `后台更新中（第 ${c.progress ?? 0}/${c.total ?? "?"} 轮），完成后会再对一遍没对上的新客户`;
  if (c.stop || c.error) return `${stepError(c)}；下次导入对账单时会接着更新`;
  if (cmp?.error) return stepError(cmp);
  if (cmp?.status === "已完成") {
    const n = (cmp.counts ?? {}) as Record<string, number>;
    return `本月 ${md(cmp.at).slice(0, 5)} 已更新：新增 ${n.新店 ?? 0} 家，下线 ${n.下线 ?? 0} 家，疑似关店 ${n.疑似关店 ?? 0} 家，信息变化 ${(n.信息变化 ?? 0) + (n.换招牌 ?? 0) + (n.疑似换ID ?? 0)} 家`;
  }
  return c.status;
});
function legacyTxt(x: Row) {
  const a = x.after ?? {}, b = x.before ?? {};
  if (x.kind === "换招牌") return `高德店名从「${b.name}」变成「${a.name}」。确认就改名，驳回保留旧名`;
  if (x.kind === "下线") return "在高德连续搜不到。确认后下线，并给对上的客户记一条流失线索";
  if (x.kind === "疑似换ID") return `旧 POI ID 搜不到，${a.meters} 米外出现同品牌的新 ID「${a.name}」。确认就把历史挂到新 ID；驳回则新 ID 当新店入库`;
  return x.kind;
}
</script>

<style scoped>
.month-page { flex: 1; min-height: 0; overflow-y: auto; }
.month-page > .cc-in { gap: 20px; }
.month-subtitle { display: flex; flex-wrap: wrap; gap: 12px; font-size: 14px; }
.month-content { display: flex; flex-direction: column; gap: 24px; min-width: 0; }
.month-stepper { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 16px; padding: 16px; }
.month-step { min-width: 0; color: var(--ink-2); }
.month-step-number { display: grid; place-items: center; width: 24px; height: 24px; border: 1px solid var(--ln-2); border-radius: 50%; font-size: 13px; margin-bottom: 6px; }
.month-step.done .month-step-number { border-color: transparent; background: var(--act); color: var(--ink); }
.month-step.cur .month-step-number { border-color: var(--ink); color: var(--ink); }
.month-step.done .month-step-title, .month-step.cur .month-step-title { color: var(--ink); font-weight: 500; }
.month-step-title { font-size: 14px; }
.month-step-description { font-size: 13px; margin-top: 2px; overflow-wrap: anywhere; }
.month-section { min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.month-section > .cc-sechd { flex-wrap: wrap; gap: 4px 12px; }
.month-operations { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.month-operation { padding: 16px; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.month-operation + .month-operation { border-left: 1px solid var(--ln); }
.month-operation b { font-weight: 500; }
.month-operation-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 4px; }
.month-upload.disabled { opacity: .45; cursor: not-allowed; }
.month-upload > span { display: inline-flex; }
.month-interrupted { padding: 8px; border-radius: 4px; background: var(--t-org-bg); color: var(--ink-2); }
.month-auto-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.month-auto-stat { all: unset; box-sizing: border-box; cursor: pointer; display: flex; flex-direction: column; background: #fff; border: 1px solid var(--ln-rail); border-radius: 8px; padding: 14px 16px; min-width: 0; }
.month-auto-stat .k { font-size: 14px; color: var(--ink-2); }
.month-auto-stat .v { font-size: 26px; line-height: 34px; font-weight: 600; }
.month-auto-stat .d { font-size: 13px; color: var(--ink-2); }
.month-auto-stat:hover { background: var(--hov); }
.month-auto-stat.on { border-color: var(--ink); box-shadow: inset 0 0 0 1px var(--ink); }
.month-auto-stat:focus-visible { outline: 2px solid var(--blue-ln); outline-offset: 2px; }
.month-table-scroll { overflow-x: auto; border: 1px solid var(--ln); border-radius: 8px; }
.month-table { min-width: 760px; }
.month-table th, .month-table td { padding-left: 10px; }
.month-table .cc-sub { font-size: 13px; }
.month-table .r { text-align: right; }
.month-link { cursor: pointer; color: var(--ink); }
.month-link:hover { text-decoration: underline; }
.month-table .month-wrap { white-space: normal; min-width: 260px; }
.month-actions { text-align: right; }
.month-actions .cc-btn + .cc-btn { margin-left: 4px; }
.month-amap { margin-top: 10px; padding: 12px; border: 1px solid var(--ln); border-radius: 8px; background: var(--sel); display: flex; flex-direction: column; gap: 8px; }
.month-kw { height: 32px; width: 200px; max-width: 100%; font-size: 13px; }
.month-area { height: 32px; width: 160px; max-width: 100%; font-size: 13px; }
.month-field { display: inline-flex; align-items: center; gap: 6px; }
.month-cand { display: flex; gap: 8px; align-items: flex-start; padding: 6px 8px; border-radius: 6px; background: #fff; border: 1px solid var(--ln); cursor: pointer; }
.month-cand input { margin-top: 3px; accent-color: var(--ink); }
.month-inlib { margin-left: 6px; height: 20px; font-size: 12px; }
@media (max-width: 1199px) {
  .month-page { padding: 32px 24px 48px; }
  .month-stepper { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .month-operations { grid-template-columns: minmax(0, 1fr); }
  .month-operation + .month-operation { border-left: 0; border-top: 1px solid var(--ln); }
}
@media (max-width: 767px) { .month-auto-stats { grid-template-columns: minmax(0, 1fr); } }
</style>
