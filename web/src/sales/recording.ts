// 跑店录音的状态：开一段 → 每 10 秒一块存进手机并排进发件箱 → 停（用户、满 60 分钟、锁屏 / 切后台、来电等中断）→ 收尾
// 同时只能录一家；中断后不自动续录，回来提示“接着录算新的一段”。
import { reactive, watch } from "vue";
import { platform } from "@/adapters/web";
import { accountScope, requireAccountScope } from "@/adapters/web/account";
import type { StopReason } from "@/adapters/types";
import { showToast } from "@/ui";
import { chunkBlobKey, enqueue, waitFor } from "./outbox";
import { uuid } from "./ids";
import { loadHome, S } from "./state";

export const REC_MAX_MIN = 60;
export const rec = reactive({
  active: null as null | { clientId: string; store: string; storeName: string; startedAt: string; sec: number },
  awake: true,
  cut: "" as string,
  starting: false,
});

const WHY: Record<StopReason, string> = {
  user: "", max: `满 ${REC_MAX_MIN} 分钟自动停止`, hidden: "锁屏或切到别的 App", interrupted: "来电、别的 App 占用麦克风或耳机断开", error: "录音出错",
};

let saved: Promise<void> | null = null;
export async function stopRecAndSave() {
  stopRec();
  await saved;
}

watch(accountScope, () => {
  stopRec();
  Object.assign(rec, { active: null, starting: false, cut: "", awake: true });
}, { flush: "sync" });

export async function startRec(store: string, storeName: string) {
  const scope = requireAccountScope();
  const sup = platform.recorder.supported();
  if (!sup.ok) return showToast(sup.why ?? "这个浏览器不能录音");
  if (rec.active) return showToast("另一家店正在录音，先停掉那一段");
  if (rec.starting) return;
  rec.starting = true;
  const clientId = uuid(), startedAt = new Date().toISOString();
  let done!: () => void;
  const finished = new Promise<void>((resolve) => { done = resolve; });
  let chain: Promise<unknown> = Promise.resolve();
  const later = (f: () => Promise<unknown>) => { chain = chain.then(f).catch((e) => { if (!scope.signal.aborted) showToast(`录音没存进手机：${(e as Error).message}`); }); };
  try {
    const { mime } = await platform.recorder.start({ chunkMs: 10_000, maxMin: REC_MAX_MIN, bitrate: 32_000 }, {
      onChunk(seq, data) {
        later(() => enqueue({ kind: "rec-chunk", clientId, seq, label: `${storeName} 录音第 ${seq + 1} 块` },
          { key: chunkBlobKey(clientId, seq), data }, scope));
      },
      onTick(sec) { if (rec.active?.clientId === clientId) rec.active.sec = sec; },
      onStop(reason, durationS, chunks) {
        if (rec.active?.clientId === clientId) rec.active = null;
        void platform.net.keepAwake(false);
        const loc = S.localRecs.find((r) => r.clientId === clientId);
        if (loc) { loc.durationS = durationS; loc.status = chunks ? "待上传" : "失败"; loc.interrupted = reason !== "user" && reason !== "max"; }
        later(async () => {
          const id = await enqueue({ kind: "rec-close", clientId, body: { chunks, durationS, reason }, label: `${storeName} 录音收尾` }, undefined, scope);
          // 收尾（拼接、转码）完了刷新今天的录音，好回放；没网就等以后
          void waitFor(id, 180_000, scope).then((r) => { if (!scope.signal.aborted && r && !("dead" in (r as object))) void loadHome(); });
        });
        void chain.finally(() => { if (saved === finished) saved = null; done(); });
        if (reason !== "user" && !scope.signal.aborted) {
          rec.cut = WHY[reason];
          if (!document.hidden) { showToast(`录音已停止：${rec.cut}。已录部分已保存`); rec.cut = ""; }
        }
      },
    });
    saved = finished;
    later(() => enqueue({ kind: "rec-open", clientId, body: { clientId, store, startedAt, mime }, label: `${storeName} 开始录音` }, undefined, scope));
    if (scope.signal.aborted) { stopRec(); return; }
    rec.active = { clientId, store, storeName, startedAt, sec: 0 };
    S.localRecs.push({ clientId, store, startedAt, durationS: null, status: "录制中", interrupted: false });
    const awake = await platform.net.keepAwake(true);
    if (!scope.signal.aborted && rec.active?.clientId === clientId) rec.awake = awake;
    else void platform.net.keepAwake(false);
  } catch (e) {
    if (!scope.signal.aborted) showToast((e as Error).message);
  } finally {
    if (!scope.signal.aborted) rec.starting = false;
  }
}

export const stopRec = () => platform.recorder.stop("user");

// 锁屏、切后台回来后提示
platform.net.onForeground(() => {
  if (rec.cut) { showToast(`录音因${rec.cut}中断，已录部分已保存；点“开始录音”接着录，算新的一段`); rec.cut = ""; }
});
