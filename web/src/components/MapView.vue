<template>
  <div ref="el" />
</template>

<script setup lang="ts">
// 地图组件：页面只传区界、门店点、图钉、路线和要缩放到哪，不直接调 Leaflet。
// 以后移植小程序只重写这个组件（原生 <map>）。坐标一律 GCJ-02，[经度, 纬度]。
import L from "leaflet";
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { MapArea, MapCircle, MapDot, MapLine, MapPin } from "@/map";
import { esc } from "@/ui";
/** Leaflet 把颜色写进 SVG 属性，属性不认 CSS 变量：页面传 "var(--pri)" 这类值时换成实际颜色 */
const cv = (c: string) => { const m = /^var\((--[\w-]+)\)$/.exec(c.trim()); return m ? getComputedStyle(document.documentElement).getPropertyValue(m[1]!).trim() || c : c; };

const props = withDefaults(defineProps<{
  areas?: MapArea[]; dots?: MapDot[]; pins?: MapPin[]; lines?: MapLine[]; circles?: MapCircle[];
  /** 变了就重新缩放到 fitTo（没给就缩放到区界） */
  fitKey?: string | number; fitTo?: [number, number][]; maxZoom?: number;
  /** 被侧栏、抽屉挡住的边距：[左上 x, y, 右下 x, y] */
  padding?: [number, number, number, number];
  center?: [number, number]; zoomControl?: boolean;
  /** 详情页、复核抽屉里的小地图：不能拖、不能缩放 */
  still?: boolean;
  /** 手机路线先画站点和路线，下一帧再铺底图。 */
  routeFirst?: boolean;
}>(), { areas: () => [], dots: () => [], pins: () => [], lines: () => [], circles: () => [], maxZoom: 15, padding: () => [32, 64, 56, 40], zoomControl: true });
const emit = defineEmits<{ dot: [id: string]; pin: [id: string]; area: [code: string] }>();

// 高德瓦片；底图降饱和在 app.css（#map .leaflet-tile-pane）
const TILE = "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}";
const el = ref<HTMLDivElement>();
let map: L.Map | null = null;
let resize: ResizeObserver | undefined;
let frame = 0;
const circleL = L.layerGroup(), areaL = L.layerGroup(), dotL = L.layerGroup(), lineL = L.layerGroup(), pinL = L.layerGroup();
const ll = ([lng, lat]: [number, number]) => L.latLng(lat, lng);

function drawAreas() {
  areaL.clearLayers();
  for (const a of props.areas) {
    const pg = L.polygon(a.rings.map((r) => r.map(ll)), {
      color: cv(a.color), weight: a.weight ?? 1.5, dashArray: a.dash ?? undefined, fill: a.fill ?? true,
      fillColor: cv(a.color), fillOpacity: a.fillOpacity ?? 0.1, interactive: !!a.interactive,
    }).addTo(areaL);
    if (a.interactive) pg.on("click", () => emit("area", a.code));
    if (a.label && a.center) {
      areaL.addLayer(L.marker(ll(a.center), { interactive: false, icon: L.divIcon({ className: "", iconSize: [0, 0], html: `<span class="alabel">${esc(a.label)}</span>` }) }));
    }
  }
}
// 全市数千个点分帧创建。切页、筛选或销毁时停止上一批，避免旧点重新出现。
let dotFrame = 0;
function drawDots() {
  cancelAnimationFrame(dotFrame);
  dotL.clearLayers();
  const dots = props.dots;
  let index = 0;
  const batch = () => {
    const until = performance.now() + 7;
    while (index < dots.length) {
      const d = dots[index++]!;
      const m = L.circleMarker(ll([d.lng, d.lat]), {
        radius: d.radius ?? 3, color: cv(d.color ?? "#fff"), weight: d.weight ?? 0.8,
        fillColor: cv(d.fillColor ?? "#8e8e93"), fillOpacity: d.fillOpacity ?? 0.8,
      });
      if (d.tooltip) m.bindTooltip(esc(d.tooltip), { direction: "top" });
      m.on("click", () => emit("dot", d.id));
      dotL.addLayer(m);
      if (index % 32 === 0 && performance.now() >= until) break;
    }
    if (index < dots.length) dotFrame = requestAnimationFrame(batch);
  };
  batch();
}
function drawCircles() {
  circleL.clearLayers();
  for (const c of props.circles) L.circle(ll([c.lng, c.lat]), { radius: c.radiusM, color: cv(c.color), weight: c.weight ?? 1, dashArray: c.dash ?? undefined, fillOpacity: c.fillOpacity ?? 0.06, interactive: false }).addTo(circleL);
}
function drawLines() {
  lineL.clearLayers();
  for (const l of props.lines) L.polyline(l.points.map(ll), { color: cv(l.color), weight: l.weight ?? 3, dashArray: l.dash ?? undefined, opacity: l.opacity ?? 0.9, interactive: false }).addTo(lineL);
}
function drawPins() {
  pinL.clearLayers();
  for (const p of props.pins) {
    const icon = p.shape === "drop"
      ? L.divIcon({ className: "", iconSize: [30, 40], iconAnchor: [15, 38], html: `<svg width="30" height="40" viewBox="0 0 30 40"><path d="M15 39C15 39 28 23 28 14A13 13 0 0 0 2 14C2 23 15 39 15 39Z" fill="${esc(cv(p.color))}" stroke="#fff" stroke-width="2"/><circle cx="15" cy="14" r="5" fill="#fff"/></svg>` })
      : L.divIcon({ className: "", iconSize: [28, 28], iconAnchor: [14, 14], html: `<div class="pin ${esc(p.cls)}" style="background:${esc(p.color)}">${p.iconHtml ?? esc(p.text)}</div>` });
    const m = L.marker(ll([p.lng, p.lat]), { zIndexOffset: p.shape === "drop" || p.cls?.includes("sel") ? 1000 : 0, icon });
    if (p.tooltip) m.bindTooltip(esc(p.tooltip), { direction: "top", offset: [0, -14] });
    m.on("click", () => emit("pin", p.id));
    pinL.addLayer(m);
  }
}
function fit() {
  if (!map) return;
  map.invalidateSize();
  const pts = props.fitTo?.length ? props.fitTo : props.areas.flatMap((a) => a.rings.flat());
  if (!pts.length) return;
  const [x0, y0, x1, y1] = props.padding;
  map.fitBounds(L.latLngBounds(pts.map(ll)).pad(0.05), { paddingTopLeft: [x0, y0], paddingBottomRight: [x1, y1], maxZoom: props.maxZoom, animate: false });
}

onMounted(() => {
  const lock = props.still ? { zoomAnimation: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false } : {};
  map = L.map(el.value!, { zoomControl: false, preferCanvas: true, fadeAnimation: false, zoomSnap: 0.5, ...lock })
    .setView(props.center ? ll(props.center) : L.latLng(39.6, 116.7), 11);
  if (props.zoomControl) {
    L.control.zoom({ position: "bottomright" }).addTo(map);
    L.control.scale({ position: "bottomright", imperial: false }).addTo(map);
  }
  // 先定位再取瓦片，避免请求默认中心附近的无关瓦片。
  fit();
  const addTiles = () => {
    if (map) L.tileLayer(TILE, { subdomains: "1234", maxZoom: 18, attribution: "© 高德地图" }).addTo(map);
  };
  if (props.routeFirst) frame = requestAnimationFrame(() => { frame = requestAnimationFrame(addTiles); });
  else addTiles();
  [areaL, circleL, dotL, lineL, pinL].forEach((g) => g.addTo(map!));
  drawAreas(); drawCircles(); drawDots(); drawLines(); drawPins();
  resize = new ResizeObserver(() => { if (el.value?.clientWidth) map?.invalidateSize(); });
  resize.observe(el.value!);
});
// 先拿掉自己的图层再移除地图：否则画布渲染器先被移除，剩下的点还在请求重绘，会报 clearRect
onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  cancelAnimationFrame(dotFrame);
  resize?.disconnect();
  [areaL, circleL, dotL, lineL, pinL].forEach((g) => g.remove());
  map?.remove(); map = null;
});

watch(() => props.areas, drawAreas, { deep: true });
watch(() => props.dots, drawDots);
watch(() => props.lines, drawLines, { deep: true });
watch(() => props.circles, drawCircles, { deep: true });
watch(() => props.pins, drawPins, { deep: true });
watch(() => props.fitKey, () => fit());
</script>
