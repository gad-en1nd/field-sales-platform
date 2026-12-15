import type { Camera, Photo } from "../types";
import { exifShotAt } from "./exif";

// 门头照：“只能现场拍”网页保证不了——<input capture> 只是提示，安卓和微信常给“相册 / 相机”二选一。
// 所以默认用页面内取景（摄像头视频流 + 截一帧），拍摄时间就是按快门的时刻；
// 拿不到摄像头时退回系统相机，读 EXIF 拍摄时间，读不到就交给后端标“照片时间不符”。

async function scale(src: CanvasImageSource, w: number, h: number, maxEdge: number, quality: number) {
  const k = Math.min(1, maxEdge / Math.max(w, h));
  const cv = document.createElement("canvas");
  cv.width = Math.round(w * k); cv.height = Math.round(h * k);
  cv.getContext("2d")!.drawImage(src, 0, 0, cv.width, cv.height);
  const blob = await new Promise<Blob | null>((r) => cv.toBlob(r, "image/jpeg", quality));
  if (!blob) throw new Error("照片压缩失败");
  return { blob, width: cv.width, height: cv.height };
}

/** 读相册/系统相机的文件并压缩。iOS 16 及以下 createImageBitmap 不认 imageOrientation，改用 <img>（iOS 13.4 起按 EXIF 转正） */
async function scaleFile(f: File, maxEdge: number, quality: number) {
  try {
    const bmp = await createImageBitmap(f, { imageOrientation: "from-image" });
    try { return await scale(bmp, bmp.width, bmp.height, maxEdge, quality); } finally { bmp.close(); }
  } catch {
    const url = URL.createObjectURL(f);
    try {
      const img = new Image(); img.src = url; await img.decode();
      return await scale(img, img.naturalWidth, img.naturalHeight, maxEdge, quality);
    } finally { URL.revokeObjectURL(url); }
  }
}

const oldIOS = () => { const m = /iP(?:hone|ad|od).* OS (\d+)_(\d+)/.exec(navigator.userAgent); return !!m && (+m[1]! < 16 || (+m[1]! === 16 && +m[2]! < 4)); };

/** 系统相机 / 相册（兜底） */
function picker(o: Parameters<Camera["capture"]>[0]): Promise<Photo | null> {
  return new Promise((resolve, reject) => {
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = "image/*"; inp.setAttribute("capture", "environment");
    inp.style.display = "none";
    document.body.appendChild(inp);
    const cancel = () => { cleanup(); resolve(null); };
    const cleanup = () => { inp.remove(); o.signal?.removeEventListener("abort", cancel); };
    o.signal?.addEventListener("abort", cancel, { once: true });
    inp.addEventListener("change", async () => {
      const f = inp.files?.[0];
      cleanup();
      if (!f) return resolve(null);
      try {
        if (o.keepOriginal) {
          if (f.size > 8 * 1024 * 1024) throw new Error("照片超过 8 MiB，请重拍");
          resolve({ blob: f, width: 0, height: 0, shotAt: await exifShotAt(f).catch(() => null), source: "picker" });
          return;
        }
        const s = await scaleFile(f, o.maxEdge, o.quality);
        resolve({ ...s, shotAt: await exifShotAt(f), source: "picker" });
      } catch (e) { reject(o.keepOriginal ? e : new Error("照片读不出来，请重拍")); }
    }, { once: true });
    inp.addEventListener("cancel", cancel, { once: true });
    // iOS 16.3 及以下选文件时没有 cancel 事件：回到页面 3 秒还没选到文件就当取消，免得按钮一直停在“拍照中”
    if (oldIOS()) window.addEventListener("focus", () => setTimeout(() => { if (inp.isConnected && !inp.files?.length) cancel(); }, 3000), { once: true });
    inp.click();
  });
}

/** 页面内取景：全屏取景框 + 快门；返回 null = 取消；抛 "fallback" = 改用系统相机 */
function live(o: Parameters<Camera["capture"]>[0]): Promise<Photo | null> {
  return new Promise(async (resolve, reject) => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false });
    } catch (e) { return reject(Object.assign(new Error((e as Error).name === "NotAllowedError" ? "没有相机权限" : "打不开摄像头"), { fallback: true })); }
    if (o.signal?.aborted) { stream.getTracks().forEach((t) => t.stop()); resolve(null); return; }
    const box = document.createElement("div");
    box.className = "camx";
    box.innerHTML = `<video playsinline autoplay muted></video><div class="camx-bar"><button type="button" data-k="cancel">取消</button>
      <button type="button" data-k="shot" class="camx-shot" aria-label="拍照"></button><button type="button" data-k="sys">系统相机</button></div>`;
    document.body.appendChild(box);
    const video = box.querySelector("video")!;
    video.srcObject = stream;
    const cancel = () => { close(); resolve(null); };
    const close = () => {
      stream.getTracks().forEach((t) => t.stop());
      box.remove();
      o.signal?.removeEventListener("abort", cancel);
    };
    o.signal?.addEventListener("abort", cancel, { once: true });
    box.addEventListener("click", async (ev) => {
      const k = (ev.target as HTMLElement).closest("button")?.dataset.k;
      if (k === "cancel") { close(); resolve(null); }
      if (k === "sys") { close(); reject(Object.assign(new Error("改用系统相机"), { fallback: true })); }
      if (k === "shot" && video.videoWidth) {
        const at = new Date().toISOString();
        try { const s = await scale(video, video.videoWidth, video.videoHeight, o.maxEdge, o.quality); close(); resolve({ ...s, shotAt: at, source: "live" }); }
        catch (e) { close(); reject(e); }
      }
    });
  });
}

export const camera: Camera = {
  async capture(o) {
    if (o.signal?.aborted) return null;
    if (window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === "function") {
      try { return await live(o); } catch (e) { if (!(e as { fallback?: boolean }).fallback) throw e; }
    }
    return picker(o);
  },
};
