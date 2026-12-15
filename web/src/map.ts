import { inject, onBeforeUnmount, provide, reactive, type InjectionKey } from "vue";

/** 地图上画的东西（MapView 的输入）。坐标 GCJ-02，[经度, 纬度] */
export type MapArea = {
  code: string; rings: [number, number][][]; center?: [number, number] | null; label?: string;
  color: string; weight?: number; dash?: string | null; fill?: boolean; fillOpacity?: number; interactive?: boolean;
};
export type MapDot = { id: string; lng: number; lat: number; radius?: number; color?: string; weight?: number; fillColor?: string; fillOpacity?: number; tooltip?: string };
/** shape = drop：选中门店的红色水滴；默认是带字的圆钉 */
export type MapPin = {
  id: string; lng: number; lat: number; text?: string; color: string; cls?: string; tooltip?: string; shape?: "drop";
  /** 只接收 ic() 生成的内置 SVG 图标。 */
  iconHtml?: string;
};
/** 按米算半径的圆：打卡判定圈、定位精度圈 */
export type MapCircle = { lng: number; lat: number; radiusM: number; color: string; weight?: number; dash?: string | null; fillOpacity?: number };
export type MapLine = { points: [number, number][]; color: string; weight?: number; dash?: string | null; opacity?: number };

/** 外壳里那张大地图的内容：哪一页在前台，就由哪一页填 */
export type MapLayers = {
  areas: MapArea[]; dots: MapDot[]; pins: MapPin[]; lines: MapLine[]; circles: MapCircle[];
  fitKey: number; fitTo: [number, number][] | undefined; maxZoom: number;
  onDot: ((id: string) => void) | null; onPin: ((id: string) => void) | null; onArea: ((code: string) => void) | null;
};
const KEY: InjectionKey<MapLayers> = Symbol("map");
const blank = (): MapLayers => ({ areas: [], dots: [], pins: [], lines: [], circles: [], fitKey: 0, fitTo: undefined, maxZoom: 15, onDot: null, onPin: null, onArea: null });

export function provideMap() {
  const m = reactive(blank()) as MapLayers;
  provide(KEY, m);
  return m;
}

/** 页面里用：拿到外壳的地图，离开页面时清空 */
export function useMap() {
  const m = inject(KEY)!;
  onBeforeUnmount(() => Object.assign(m, blank(), { fitKey: m.fitKey }));
  return {
    layers: m,
    fit(to?: [number, number][], maxZoom = 15) { m.fitTo = to; m.maxZoom = maxZoom; m.fitKey++; },
  };
}
