<template>
  <div class="sheet sales-sheet" @click.self="close">
    <div class="sbox sales-sheet-box" aria-modal="true" role="dialog" :aria-label="edit ? '改今天的打卡' : '到店打卡'">
      <h2>{{ edit ? "改今天的打卡" : phone && st ? st.name : "到店打卡" }}</h2>
      <div v-if="!phone" class="sales-sheet-meta">
        <span>{{ st?.name ?? "…" }}</span>
        <span>{{ dshort(st?.district) }}</span>
        <span v-if="lane" class="cc-tag" :class="lane === '1' ? 'red' : lane === '2' || lane === '3' ? 'blue' : lane === '4' || lane === '5' ? 'pur' : 'gry'">{{ LANE[lane]?.s ?? lane }}</span>
        <span>{{ lane ? posTxt : "计划外" }}</span>
      </div>
      <template v-if="stage === 'loc'">
        <div class="sales-location">
          正在定位…
          {{ cur ? ` 当前精度 ±${cur} m` : "" }}
          <div class="cc-sub" style="margin-top:4px">最多 10 秒，取精度最好的一次</div>
        </div>
        <div class="sales-sheet-actions">
          <button class="cc-btn md" @click="close">取消</button>
        </div>
      </template>
      <template v-else-if="stage === 'fail'">
        <div class="sales-location sales-location-bad">{{ failMsg }}</div>
        <div class="sales-choices">
          <button class="cc-btn md sales-choice" @click="noFix">不带定位打卡（进待复核）</button>
          <button class="cc-btn md sales-choice" @click="locate">重新定位</button>
        </div>
        <div class="sales-sheet-actions">
          <button class="cc-btn md" @click="close">取消</button>
        </div>
      </template>
      <template v-else-if="stage === 'form'">
        <template v-if="!edit">
          <!-- 手机：离门店多远直接写成大数字，不再放灰底提示块 -->
          <div v-if="phone" class="ph-stat ci-dist">
            <template v-if="fix && distanceM != null"><b>{{ distanceM < 1000 ? distanceM : (distanceM / 1000).toFixed(1) }}</b><small>{{ distanceM < 1000 ? "m" : "km" }}</small></template>
            <b v-else>—</b>
            <span class="sp" />
            <span class="sub" :class="{ bad: locBad }">{{ !fix ? "无定位，进待复核" : flags.includes("距离异常") ? "离门店太远，进待复核" : flags.includes("定位不准") ? `定位不准 ±${fix.accuracy ?? "?"} m` : `离门店 · ±${fix.accuracy ?? "?"} m` }}</span>
          </div>
          <div v-else class="sales-location" :class="locBad ? 'sales-location-bad' : 'sales-location-ok'">
            <template v-if="!fix">
              <div class="sales-location-title">无定位</div>
              可以打卡，记录进待复核
            </template>
            <template v-else>
              <div class="sales-location-title">
                <span v-html="ic(locBad ? 'mapPin' : 'check')" />
                {{ flags.includes("距离异常") ? "距离异常" : flags.includes("定位不准") ? "定位不准" : "已在门店附近" }}
              </div>
              距门店
              {{ km(distanceM!) }}
              ，定位精度 ±
              {{ fix.accuracy ?? "?" }}
              m
            </template>
          </div>
          <div class="sales-field-label">门头照，必拍</div>
          <div class="sales-photo-row">
            <img v-if="photo" class="sales-photo" :src="photo.url" alt="门头照">
            <span v-if="!photo" class="sales-photo sales-photo-placeholder" v-html="ic('camera', 20)" />
            <button class="cc-btn md" :class="{ pri: !photo }" :disabled="shooting" @click="shoot">{{ shooting ? "正在处理…" : photo ? "重拍" : "拍门头照" }}</button>
            <span v-if="photo" class="cc-sub">{{ photo.source === "live" ? "现场拍" : photo.shotAt ? `系统相机，拍摄于 ${hm(photo.shotAt)}` : "系统相机，读不到拍摄时间" }}</span>
          </div>
        </template>
        <div class="sales-field-label">拜访结果{{ isCust ? "，已合作客户" : "" }}</div>
        <div class="sales-choices">
          <button class="cc-btn md sales-choice" v-for="k in resOpts" :key="k" :class="{ on: result === k }" @click="result = k">{{ RESULTS[k].replaceAll(' · ', '，') }}</button>
        </div>
        <template v-if="needGap">
          <div class="sales-field-label">保供预警原因，必选</div>
          <div class="sales-choices">
            <button class="cc-btn md sales-choice" v-for="x in GAP_REASONS" :key="x" :class="{ on: gapReason === x }" @click="gapReason = x">{{ x }}</button>
          </div>
        </template>
        <template v-if="result === 'follow'">
          <div class="sales-field-label">约定日期</div>
          <input class="cc-input" v-model="promisedDate" type="date" :min="todayStr">
        </template>
        <div class="sales-field-label">拜访清单，{{ needForm ? "带 * 的必填" : "选填" }}，已填 {{ pct(fullness(answers)) }}</div>
        <div class="sales-field-note">门店档案{{ prof.t ? `：已带出 ${hm(prof.t)} ${prof.who ?? ""} 填的，只改变化的` : "：第一次填，下次自动带出" }}</div>
        <div class="sales-form-grid">
          <div v-for="f in PROFILE" :key="f.id" class="sales-form-field">
            <span>
              {{ f.n }}
              <i v-if="needForm && REQUIRED_WHEN_MET.includes(f.id)"> *</i>
            </span>
            <input class="cc-input" v-if="FORM_KIND[f.id]!.kind === 'text'" v-model="answers[f.id] as string" :placeholder="FORM_KIND[f.id]!.ph" :inputmode="f.id === 'contact' ? 'text' : undefined">
            <div v-else class="sales-choices">
              <button class="cc-btn md sales-choice" v-for="o in optsOf(f.id)" :key="o" :class="{ on: isOn(f.id, o) }" @click="pick(f.id, o)">{{ o }}</button>
            </div>
          </div>
        </div>
        <div class="sales-field-note">本次拜访</div>
        <div class="sales-form-grid">
          <div class="sales-form-field">
            <span>需求</span>
            <div class="sales-choices">
              <button class="cc-btn md sales-choice" v-for="o in NEED_OPTS" :key="o" :class="{ on: isOn('need', o) }" @click="pick('need', o)">{{ o }}</button>
            </div>
          </div>
        </div>
        <div class="sales-field-label">备注（选填）</div>
        <textarea class="cc-input" v-model="note" maxlength="500" placeholder="见到谁、聊了什么、下一步" />
        <div v-if="!edit" class="sales-audio-summary">
          <span v-html="ic('mic', 14)" />
          {{ recs.length ? `今天在这家店录了 ${recs.length} 段，共 ${mmss(recs.reduce((t, r) => t + (r.durationS ?? 0), 0))}，自动挂到这次拜访` : "没有录音。需要时在门店页点“开始录音”，先录后打卡也行" }}
        </div>
        <div v-if="result || flags.length" class="cc-tip sales-after">
          <template v-if="result">
            <b>提交后：</b>
            {{ afterText(result, { lane, gapReason, promisedDate: promisedDate || null, cooldownDays: rules.cooldownDays }) }}
          </template>
          <template v-if="result && flags.length && !edit">
            <br>
          </template>
          <template v-if="flags.length && !edit">
            <b>进待复核：</b>
            {{ flags.join("、") }}
            。先按有效处理，运营驳回才作废；
            {{ rules.autoDays }}
            天没审自动通过
          </template>
        </div>
        <div v-if="submitErr" class="cc-warn" style="margin-top:10px">{{ submitErr }}</div>
        <div class="sales-sheet-footer">
          <div class="sales-sheet-actions">
            <button class="cc-btn md" @click="close">取消</button>
            <button class="cc-btn md pri" :disabled="!!miss.length || busy" @click="submit">{{ busy ? "正在提交…" : edit ? "保存修改" : "完成打卡" }}</button>
          </div>
          <div class="cc-sub" style="text-align:right;margin-top:6px">{{ miss.length ? `还差：${miss.join("、")}` : "" }}</div>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
// 到店打卡：定位 → 失败可不带定位 → 门头照 + 拜访结果 + 拜访清单 → 进发件箱（照片在前、打卡在后）→ 联网就传
// edit：当天改结果、备注、清单，不能改时间、位置、照片
import { usePhone, phoneGet } from "@/phone";
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { api, apiRequest, withVerifiedAccount } from "@/api/client";
import { platform } from "@/adapters/web";
import { requireAccountScope } from "@/adapters/web/account";
import type { Fix, Photo } from "@/adapters/types";
import { ask, dshort, hm, ic, km, mmss, pct, showToast } from "@/ui";
import { uuid } from "@/sales/ids";
import { discard, enqueue, photoBlobKey, waitFor } from "@/sales/outbox";

import { city } from "@/session";
import { type EditTarget, itemOf, posOf, recsOf, S } from "@/sales/state";
import { afterText, FORM_KIND, GAP_REASONS, MEET_NEW, NEED_OPTS, previewFlags, REQUIRED_WHEN_MET, VOL_OPTS } from "@shared/checkin";
import { meters } from "@shared/geo";
import { DAYN, FORM_FIELDS, filled, fullness, LANE, RES_CUST, RES_NEW, RESULTS, type ResultKey } from "@shared/visit";
import type { StoreView } from "./SalesStore.vue";

const props = defineProps<{ storeCode: string; edit?: EditTarget }>();
const phone = usePhone();
let closed = false;
const scope = requireAccountScope();
const emit = defineEmits<{ close: []; done: [] }>();
const ACTIVE = ["coop_multi", "coop_milk_only", "coop_aux_only", "coop_other"];
const PROFILE = FORM_FIELDS.filter((f) => FORM_KIND[f.id]?.group === "profile");
const rules = computed(() => S.home?.rules ?? { radius: 300, accMax: 150, photoMin: 15, lateHours: 36, cooldownDays: 5, autoDays: 5 });
const todayStr = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

type Shot = Photo & { url: string };
const stage = ref<"loc" | "fail" | "form">(props.edit ? "form" : "loc");
const cur = ref<number | null>(null), failMsg = ref("");
const fix = ref<Fix | null>(null);
const photo = ref<Shot | null>(null), shooting = ref(false);
const result = ref<string | null>(props.edit?.result ?? null);
const gapReason = ref<string | null>(props.edit?.gapReason ?? null);
const promisedDate = ref<string>(props.edit?.promisedDate ?? "");
const note = ref(props.edit?.note ?? "");
const answers = reactive<Record<string, string | string[]>>({});
const busy = ref(false), submitErr = ref("");

// 门店：在线取详情（合作状态、档案预填）；离线退回计划卡里的信息，合作状态按泳道猜（① ② 是老客）
const detail = ref<StoreView | null>(null);
const it = computed(() => itemOf(props.storeCode));
const st = computed(() => detail.value
  ? { name: detail.value.name, district: detail.value.district?.name ?? null, lng: detail.value.lng, lat: detail.value.lat }
  : it.value ? { name: it.value.store.name, district: it.value.store.district, lng: it.value.store.lng, lat: it.value.store.lat } : null);
const lane = computed(() => it.value?.lane ?? null);
const posTxt = computed(() => { if (!it.value) return ""; const p = posOf(it.value); return ` 周${DAYN[p.d]} 第 ${p.n} 站`; });
const isCust = computed(() => detail.value ? !!detail.value.coop && ACTIVE.includes(detail.value.coop) : lane.value === "1" || lane.value === "2");
const resOpts = computed<ResultKey[]>(() => (isCust.value ? RES_CUST : RES_NEW));
const needGap = computed(() => lane.value === "1" && result.value === "c_met");
const needForm = computed(() => !isCust.value && !!result.value && MEET_NEW.includes(result.value));
const recs = computed(() => recsOf(props.storeCode));
const milk = ref<string[]>([]);
const optsOf = (id: string) => (id === "milk" ? milk.value : id === "vol" ? VOL_OPTS : []);
const isOn = (id: string, o: string) => { const v = answers[id]; return Array.isArray(v) ? v.includes(o) : v === o; };
function pick(id: string, o: string) {
  if (FORM_KIND[id]?.kind === "one") { answers[id] = answers[id] === o ? "" : o; return; }
  const v = Array.isArray(answers[id]) ? [...(answers[id] as string[])] : [];
  answers[id] = v.includes(o) ? v.filter((x) => x !== o) : [...v, o];
}

const prof = computed(() => {
  const vs = (detail.value?.visits ?? []).filter((v) => v.reviewStatus !== "驳回");
  const last = vs.find((v) => FORM_FIELDS.some((f) => filled(v.answers?.[f.id])));
  return { t: last?.deviceTime ?? null, who: last?.salesperson ?? null };
});
function prefill() {
  const src = props.edit?.answers;
  if (src) { for (const [k, v] of Object.entries(src)) answers[k] = Array.isArray(v) ? v.map(String) : String(v ?? ""); return; }
  // 门店档案：每项取最近一次填过的，本次需求不带
  const vs = (detail.value?.visits ?? []).filter((v) => v.reviewStatus !== "驳回");
  for (const f of PROFILE) {
    const v = vs.find((x) => filled(x.answers?.[f.id]));
    if (v) { const x = v.answers[f.id]; answers[f.id] = Array.isArray(x) ? x.map(String) : String(x ?? ""); }
  }
}

const distanceM = computed(() => fix.value && st.value ? Math.round(meters([fix.value.lng, fix.value.lat], [st.value.lng, st.value.lat])) : null);
const now = ref(Date.now());
const flags = computed(() => props.edit ? [] : previewFlags({ distanceM: distanceM.value, accuracy: fix.value?.accuracy ?? null, located: !!fix.value, photoShotAt: photo.value?.shotAt ?? null, now: now.value }, rules.value));
const locBad = computed(() => !fix.value || flags.value.includes("距离异常") || flags.value.includes("定位不准"));
const miss = computed(() => {
  const m: string[] = [];
  if (!props.edit && !photo.value) m.push("门头照");
  if (!result.value) m.push("拜访结果");
  if (needGap.value && !gapReason.value) m.push("保供预警原因");
  if (needForm.value) for (const id of REQUIRED_WHEN_MET) if (!filled(answers[id])) m.push(FORM_FIELDS.find((f) => f.id === id)!.n);
  return m;
});

let abort: AbortController | null = null;
async function locate() {
  stage.value = "loc"; cur.value = null;
  abort = new AbortController();
  const r = await platform.geo.bestFix({ maxMs: 10_000, goodEnough: 20, onProgress: (a) => { cur.value = a; }, signal: abort.signal });
  if (abort.signal.aborted) return;
  if (r.fix) { fix.value = r.fix; stage.value = "form"; } else { failMsg.value = r.message ?? "拿不到定位"; stage.value = "fail"; }
}
const noFix = () => { fix.value = null; stage.value = "form"; };

async function shoot() {
  shooting.value = true;
  try {
    const p = await platform.camera.capture({ maxEdge: 1600, quality: 0.8, signal: scope.signal });
    if (!p || scope.signal.aborted || closed) return;
    if (photo.value) URL.revokeObjectURL(photo.value.url);
    photo.value = { ...p, url: URL.createObjectURL(p.blob) };
    now.value = Date.now();
  } catch (e) { showToast((e as Error).message || "拍照失败，请重拍"); } finally { shooting.value = false; }
}

const clean = () => Object.fromEntries(Object.entries(answers).filter(([, v]) => filled(v)));
async function submit() {
  if (scope.signal.aborted || closed) return;
  busy.value = true; submitErr.value = "";
  const visit = { result: result.value, gapReason: needGap.value ? gapReason.value : null, promisedDate: result.value === "follow" ? promisedDate.value || null : null, note: note.value.trim() || null, answers: clean() };
  try {
    if (props.edit) {
      const r = await api.post<{ changed: string[] }>(`/sales/checkins/${props.edit.code}/edit`, visit);
      showToast(r.changed.length ? `已保存修改（${r.changed.length} 项）` : "没有改动");
      emit("done");
      return;
    }
    const name = st.value?.name ?? props.storeCode, p = photo.value!, photoId = uuid();
    const f = fix.value;
    const body = {
      clientId: uuid(), store: props.storeCode, deviceTime: new Date().toISOString(),
      fix: f ? { lng: f.lng, lat: f.lat, rawLng: f.rawLng, rawLat: f.rawLat, rawCrs: f.rawCrs, accuracy: f.accuracy } : null,
      photos: [{ id: photoId, takenAt: p.shotAt, source: p.source, size: p.blob.size }], clockSkewMs: platform.auth.clockSkewMs(), ...visit,
    };
    const cid = await enqueue({ kind: "checkin", body, label: `${name} 打卡` }, { key: photoBlobKey(photoId), data: p.blob }, scope);
    const r = await waitFor<{ code: string; flags: string[]; after: string; duplicate?: boolean }>(cid, 15_000, scope);
    if (scope.signal.aborted || closed) return;
    if (r && "dead" in r) { await discard(cid); submitErr.value = `没提交上：${r.dead}`; return; }
    if (r) showToast(`已打卡「${name}」${r.flags.length ? `，进待复核（${r.flags.join("、")}）` : ""}${r.after ? ` · ${r.after}` : ""}`);
    else showToast(`「${name}」的打卡已存在手机里，联网后自动上传（时间、位置按现在记）`);
    emit("done");
  } catch (e) { submitErr.value = (e as Error).message; } finally { busy.value = false; }
}

// 填了东西再取消要确认一次（手机上点遮罩、点取消都会走这里）
const dirty = computed(() => !props.edit && (!!photo.value || !!result.value || !!gapReason.value || !!note.value.trim()
  || Object.values(answers).some((v) => (Array.isArray(v) ? v.length > 0 : !!v))));
async function close() {
  if (busy.value) return;
  if (dirty.value && (await ask({ title: "放弃这次打卡？", body: "拍的照片和填的内容都不会保存。", ok: "放弃", danger: true })).choice !== "ok") return;
  abort?.abort(); emit("close");
}
let tick = 0;
onMounted(async () => {
  tick = window.setInterval(() => { now.value = Date.now(); }, 30_000);
  if (!props.edit) void locate();
  const c = city.value?.code ?? S.home?.city.code;
  const cacheKey = `milk-brands:${c}`;
  const [d, m] = await Promise.allSettled([phoneGet<StoreView>(`/stores/${props.storeCode}`, undefined, S.recordsKey), c ? withVerifiedAccount(scope, (signal) => apiRequest<{ name: string }[]>("GET", "/milk-brands", undefined, { query: { city: c }, signal })) : []]);
  if (scope.signal.aborted || closed) return;
  if (d.status === "fulfilled") detail.value = d.value;
  if (m.status === "fulfilled") { milk.value = m.value.map((x) => x.name); void scope.store.set(cacheKey, [...milk.value]).catch(() => {}); }
  else milk.value = (await scope.store.get<string[]>(cacheKey).catch(() => null)) ?? [];
  // 档案里有、品牌字典里已经没有的，也显示出来
  prefill();
  const had = answers.milk;
  if (Array.isArray(had)) milk.value = [...milk.value, ...had.filter((x) => !milk.value.includes(x))];
  if (result.value && !resOpts.value.includes(result.value as ResultKey)) result.value = null;
});
onBeforeUnmount(() => { closed = true; abort?.abort(); clearInterval(tick); if (photo.value) URL.revokeObjectURL(photo.value.url); });
</script>
