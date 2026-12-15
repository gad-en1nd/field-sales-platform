import type { Recorder, RecHandlers, StopReason } from "../types";

// 跑店录音：MediaRecorder 每 chunkMs 交一块，交出来就存进手机，中断时已录部分不丢。
// 网页录音在锁屏、切到别的 App、来电、蓝牙耳机断开时会停：除了 visibilitychange，还要听音轨 mute / ended 和 pagehide。
// iOS Safari 出 audio/mp4，安卓 Chrome 出 audio/webm;codecs=opus；后端统一转码。
const PREFER = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"];

type Cur = { mr: MediaRecorder; stream: MediaStream; h: RecHandlers; t0: number; seq: number; tick: number; max: number; reason: StopReason | null; off: () => void };
let cur: Cur | null = null;

function pickMime() {
  if (typeof MediaRecorder === "undefined") return null;
  return PREFER.find((m) => MediaRecorder.isTypeSupported?.(m)) ?? "";
}

export const recorder: Recorder = {
  supported() {
    if (!window.isSecureContext) return { ok: false, mime: null, why: "要用 https 打开才能录音" };
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") return { ok: false, mime: null, why: "这个浏览器不支持页面内录音" };
    return { ok: true, mime: pickMime() };
  },
  active: () => !!cur,
  async start(o, h) {
    if (cur) throw new Error("已经在录另一段了");
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch (e) { throw new Error((e as Error).name === "NotAllowedError" ? "没有麦克风权限：请在手机设置里允许这个浏览器使用麦克风" : "打不开麦克风"); }
    const mime = pickMime() ?? "";
    const mr = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: o.bitrate });
    const c: Cur = { mr, stream, h, t0: Date.now(), seq: 0, tick: 0, max: 0, reason: null, off: () => {} };
    mr.ondataavailable = (e) => { if (e.data.size) h.onChunk(c.seq++, e.data); };
    mr.onstop = () => {
      clearInterval(c.tick); clearTimeout(c.max); c.off();
      stream.getTracks().forEach((t) => t.stop());
      if (cur === c) cur = null;
      h.onStop(c.reason ?? "interrupted", Math.round((Date.now() - c.t0) / 1000), c.seq);
    };
    mr.onerror = () => recorder.stop("error");
    // 中断：锁屏 / 切后台、页面要关、音轨被系统收走（来电、别的 App 抢麦克风、蓝牙断开）
    const onVis = () => { if (document.hidden) recorder.stop("hidden"); };
    const onHide = () => recorder.stop("hidden");
    const onTrack = () => recorder.stop("interrupted");
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onHide);
    stream.getAudioTracks().forEach((t) => { t.addEventListener("ended", onTrack); t.addEventListener("mute", onTrack); });
    c.off = () => {
      document.removeEventListener("visibilitychange", onVis); window.removeEventListener("pagehide", onHide);
      stream.getAudioTracks().forEach((t) => { t.removeEventListener("ended", onTrack); t.removeEventListener("mute", onTrack); });
    };
    c.tick = window.setInterval(() => h.onTick?.(Math.round((Date.now() - c.t0) / 1000)), 1000);
    c.max = window.setTimeout(() => recorder.stop("max"), o.maxMin * 60_000);
    cur = c;
    mr.start(o.chunkMs);
    return { mime: mr.mimeType || mime || "audio/webm" };
  },
  stop(reason = "user") {
    const c = cur;
    if (!c || c.reason) return;
    c.reason = reason;
    try { c.mr.requestData(); } catch { /* 已停 */ }
    try { c.mr.stop(); } catch { c.mr.onstop?.(new Event("stop")); }
  },
};
