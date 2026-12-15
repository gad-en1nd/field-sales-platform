<template>
  <div class="sheet sales-sheet" @click.self="close">
    <div class="sbox sales-sheet-box sales-report-box" aria-modal="true" role="dialog" aria-label="上报新店">
      <h2>上报新店</h2>
      <div class="sales-field-label">店名</div>
      <input v-model="name" class="cc-input" maxlength="60" placeholder="门头上的店名" @change="checkNear">
      <div class="sales-field-label">业态</div>
      <div class="sales-choices">
        <button class="cc-btn md sales-choice" v-for="[k, n] in BIZ4" :key="k" :class="{ on: biz === k }" @click="biz = k">{{ k === "coffee" ? "咖啡馆" : n }}</button>
      </div>
      <div class="sales-field-label">位置</div>
      <div class="sales-location" :class="{ 'sales-location-bad': locCls === 'bad' }" style="margin:6px 0 8px">{{ locTxt }}</div>
      <div class="sales-photo-row">
        <button class="cc-btn md" :disabled="locating" @click="locate">{{ locating ? `正在定位…${cur ? ` ±${cur} m` : ""}` : fix ? "重新定位" : "用当前定位" }}</button>
      </div>
      <div v-if="near?.similar.length" class="cc-warn sales-after">
        <b>附近有相近的店：</b>
        {{ near.similar.map((s) => `${s.name}（${s.distanceM} 米）`).join("、") }}
        。确认不是同一家再上报
      </div>
      <div class="sales-field-label">门头照，必拍</div>
      <div class="sales-photo-row">
        <img v-if="photo && !previewFailed" class="sales-photo" :src="photo.url" alt="门头照" @error="previewFailed = true">
        <span v-else class="sales-photo sales-photo-placeholder" v-html="ic('camera', 20)" />
        <span v-if="previewFailed" class="cc-sub">已选照片，当前浏览器无法预览</span>
        <button class="cc-btn md" :class="{ pri: !photo }" :disabled="shooting" @click="shoot">{{ shooting ? "正在处理…" : photo ? "重拍" : "拍门头照" }}</button>
      </div>
      <div v-if="err" class="cc-warn" style="margin-top:10px">{{ err }}</div>
      <div class="sales-sheet-footer">
        <div class="sales-sheet-actions">
          <button class="cc-btn md" @click="close">取消</button>
          <button class="cc-btn md pri" :disabled="!ready || busy" @click="submit">{{ busy ? "正在上报…" : "上报" }}</button>
        </div>
        <div v-if="!ready" class="cc-sub" style="text-align:right;margin-top:6px">{{ missTxt }}</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 上报新店：店名、业态、当前定位、门头照；区县、附近相近的店在线时先查一次。进发件箱，离线也能报
import { computed, onBeforeUnmount, ref } from "vue";
import { api } from "@/api/client";
import { platform } from "@/adapters/web";
import { requireAccountScope } from "@/adapters/web/account";
import type { Fix, Photo } from "@/adapters/types";
import { ask, dshort, ic, showToast } from "@/ui";
import { uuid } from "@/sales/ids";
import { discard, enqueue, photoBlobKey, waitFor } from "@/sales/outbox";

import { S } from "@/sales/state";
import { BIZ4 } from "@shared/checkin";

let closed = false;
const scope = requireAccountScope();
const props = defineProps<{ initName?: string }>();
const emit = defineEmits<{ close: []; done: [r: { store: string; mine?: boolean } | null] }>();
// 从搜索页“搜不到？上报新店”进来时带上搜的店名
const name = ref(props.initName ?? ""), biz = ref<string>("coffee");
const fix = ref<Fix | null>(null), locating = ref(false), cur = ref<number | null>(null);
const near = ref<{ district: { name: string; mine?: boolean } | null; similar: { code: string; name: string; distanceM: number }[] } | null>(null);
const nearErr = ref(false);
const photo = ref<(Photo & { url: string }) | null>(null), shooting = ref(false);
const previewFailed = ref(false);
const busy = ref(false), err = ref("");

const city = computed(() => S.home?.city.name ?? "本城");
const locCls = computed(() => !fix.value ? "" : near.value && !near.value.district ? "bad" : "ok");
const locTxt = computed(() => {
  if (!fix.value) return "还没取位置";
  const a = `已定位 ±${fix.value.accuracy ?? "?"} m`;
  if (nearErr.value) return `${a}；离线，区县等上传时再校验`;
  if (!near.value) return `${a}；正在查区县…`;
  if (!near.value.district) return `${a}；不在${city.value}的区县内，不能上报`;
  return `${a}；${dshort(near.value.district.name)}${near.value.district.mine ? "" : "；不是你的片区，上报后你不能打卡"}`;
});
const ready = computed(() => !!name.value.trim() && !!photo.value && !!fix.value && !(near.value && !near.value.district));

async function locate() {
  locating.value = true; cur.value = null; err.value = "";
  const r = await platform.geo.bestFix({ maxMs: 10_000, goodEnough: 20, onProgress: (a) => { cur.value = a; } });
  locating.value = false;
  if (!r.fix) { err.value = r.message ?? "拿不到定位"; return; }
  fix.value = r.fix;
  await checkNear();
}
async function checkNear() {
  if (!fix.value) return;
  near.value = null; nearErr.value = false;
  try { near.value = await api.get("/sales/nearby", { lng: fix.value.lng, lat: fix.value.lat, name: name.value.trim() }); } catch { nearErr.value = true; }
}
async function shoot() {
  shooting.value = true;
  try {
    const p = await platform.camera.capture({ maxEdge: 1600, quality: 0.8, signal: scope.signal, keepOriginal: true });
    if (!p || scope.signal.aborted || closed) return;
    if (photo.value) URL.revokeObjectURL(photo.value.url);
    previewFailed.value = false;
    photo.value = { ...p, url: URL.createObjectURL(p.blob) };
  } catch (e) { showToast((e as Error).message || "拍照失败，请重拍"); } finally { shooting.value = false; }
}
async function submit() {
  if (scope.signal.aborted || closed) return;
  busy.value = true; err.value = "";
  try {
    const f = fix.value!, p = photo.value!, photoId = uuid(), n = name.value.trim();
    const body = {
      clientId: uuid(), name: n, bizType: biz.value, deviceTime: new Date().toISOString(),
      fix: { lng: f.lng, lat: f.lat, rawLng: f.rawLng, rawLat: f.rawLat, rawCrs: f.rawCrs, accuracy: f.accuracy },
      photo: { id: photoId, takenAt: p.shotAt, source: p.source, size: p.blob.size },
    };
    const id = await enqueue({ kind: "store-report", body, label: `上报新店「${n}」` }, { key: photoBlobKey(photoId), data: p.blob }, scope);
    const r = await waitFor<{ store: string; mine?: boolean }>(id, 15_000, scope);
    if (scope.signal.aborted || closed) return;
    if (r && "dead" in r) { await discard(id); err.value = `没报上：${r.dead}`; return; }
    if (r) showToast(r.mine == null ? "已上报，运营审核后入库" : r.mine ? "已上报，运营审核后入库；现在就可以打卡（计划外）" : "已上报，运营审核后入库；这家店不在你的片区，不能打卡");
    else showToast(`「${n}」已存在手机里，联网后自动上报`);
    emit("done", r ?? null);
  } catch (e) { err.value = (e as Error).message; } finally { busy.value = false; }
}
const missTxt = computed(() => {
  const m = [!name.value.trim() && "店名", !fix.value && "位置", !photo.value && "门头照"].filter(Boolean);
  return m.length ? `还差：${m.join("、")}` : near.value && !near.value.district ? "这个位置不在本城的区县里" : "";
});
async function close() {
  if (busy.value) return;
  if ((name.value.trim() !== (props.initName ?? "").trim() || photo.value)
    && (await ask({ title: "放弃上报？", body: "填的店名和拍的照片都不会保存。", ok: "放弃", danger: true })).choice !== "ok") return;
  emit("close");
}
onBeforeUnmount(() => { closed = true; if (photo.value) URL.revokeObjectURL(photo.value.url); });
</script>
