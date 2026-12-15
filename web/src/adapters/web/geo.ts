import { toGcj } from "@shared/geo";
import type { Fix, FixResult, Geo } from "../types";

// 浏览器定位：watchPosition 持续拿，取精度最好的一次。标准浏览器给的是 WGS-84。
// 部分国产浏览器 / WebView 可能已经是 GCJ-02（换机型时先站在已知点核对）；到时按入口改 RAW_CRS。
const RAW_CRS: Fix["rawCrs"] = "wgs84";
let lastFix: Fix | null = null;

export const geo: Geo = {
  last: () => lastFix,
  bestFix({ maxMs, goodEnough, onProgress, signal }) {
    return new Promise<FixResult>((resolve) => {
      if (!window.isSecureContext) return resolve({ fix: null, failure: "insecure", message: "这个页面拿不到定位：要用 https 打开" });
      if (!navigator.geolocation) return resolve({ fix: null, failure: "unavailable", message: "这个浏览器不支持定位" });
      let best: GeolocationPosition | null = null, n = 0, done = false;
      const finish = (r: FixResult) => {
        if (done) return; done = true;
        navigator.geolocation.clearWatch(id); clearTimeout(timer);
        if (r.fix) lastFix = r.fix;
        resolve(r);
      };
      const toFix = (p: GeolocationPosition): Fix => {
        const [lng, lat] = toGcj(p.coords.longitude, p.coords.latitude, RAW_CRS);
        return { lng, lat, rawLng: p.coords.longitude, rawLat: p.coords.latitude, rawCrs: RAW_CRS, accuracy: Math.round(p.coords.accuracy), samples: n, at: new Date(p.timestamp).toISOString() };
      };
      const id = navigator.geolocation.watchPosition((p) => {
        n++;
        if (!best || p.coords.accuracy < best.coords.accuracy) best = p;
        onProgress?.(Math.round(best.coords.accuracy));
        if (best.coords.accuracy <= goodEnough) finish({ fix: toFix(best) });
      }, (e) => {
        if (e.code === e.PERMISSION_DENIED) finish({ fix: null, failure: "denied", message: "没有定位权限：请在手机设置里允许这个浏览器使用位置（iPhone 还要打开“精确位置”）" });
        // 其余错误（暂时拿不到）继续等到超时
      }, { enableHighAccuracy: true, maximumAge: 0, timeout: maxMs });
      const timer = window.setTimeout(() => finish(best ? { fix: toFix(best) } : { fix: null, failure: "timeout", message: `${Math.round(maxMs / 1000)} 秒内没拿到定位` }), maxMs);
      signal?.addEventListener("abort", () => finish(best ? { fix: toFix(best) } : { fix: null, failure: "timeout", message: "已取消" }));
    });
  },
};
