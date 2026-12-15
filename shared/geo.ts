// 坐标与距离，前端和以后的小程序共用。坐标一律 GCJ-02（高德）；[经度, 纬度]。

/** 浏览器定位是 WGS-84，高德门店是 GCJ-02：比距离前先换算（不换会偏几百米） */
export function wgs2gcj(lng: number, lat: number): [number, number] {
  const a = 6378245, ee = 0.00669342162296594323, PI = Math.PI, x = lng - 105, y = lat - 35;
  let dLat = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x)) + ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3
    + ((20 * Math.sin(y * PI) + 40 * Math.sin((y / 3) * PI)) * 2) / 3 + ((160 * Math.sin((y / 12) * PI) + 320 * Math.sin((y * PI) / 30)) * 2) / 3;
  let dLng = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x)) + ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3
    + ((20 * Math.sin(x * PI) + 40 * Math.sin((x / 3) * PI)) * 2) / 3 + ((150 * Math.sin((x / 12) * PI) + 300 * Math.sin((x / 30) * PI)) * 2) / 3;
  const rad = (lat / 180) * PI;
  let m = Math.sin(rad); m = 1 - ee * m * m;
  const sm = Math.sqrt(m);
  dLat = (dLat * 180) / (((a * (1 - ee)) / (m * sm)) * PI);
  dLng = (dLng * 180) / ((a / sm) * Math.cos(rad) * PI);
  return [lng + dLng, lat + dLat];
}

/** 平台给的原值换成 GCJ-02：已经是 GCJ-02 的（小程序 type:'gcj02'、部分国产浏览器）不再换，防止重复换算 */
export const toGcj = (lng: number, lat: number, crs: "wgs84" | "gcj02"): [number, number] => (crs === "wgs84" ? wgs2gcj(lng, lat) : [lng, lat]);

/** 两点直线距离（米） */
export function meters(a: [number, number], b: [number, number]) {
  const R = 6371000, rad = Math.PI / 180, dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
