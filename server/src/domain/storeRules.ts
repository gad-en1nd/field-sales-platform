// 门店库规则：业态、连锁、品牌比对键。

export type AmapPoi = {
  id: string;
  name: string;
  typecode: string;
  location: string; // "经度,纬度"，GCJ-02
  address?: string | [] | null;
  adcode?: string;
  adname?: string;
  cityname?: string;
  photos?: unknown[] | null;
  business?: {
    tel?: string; rating?: string; cost?: string; opentime_week?: string; opentime_today?: string;
  } | null;
};

export type BizType = "coffee" | "tea" | "bakery";

// 业态按高德类型码；同一 POI 挂多个码时，含咖啡厅的算咖啡；轻餐类（0502 / 0503 / 0504）不算
const BIZ: [BizType, string[]][] = [["coffee", ["0505"]], ["tea", ["0506", "0507"]], ["bakery", ["0508", "0509"]]];
const MEAL = ["0502", "0503", "0504"];
const COFFEE_NAME = /咖啡|coffee|caf[eé]|珈琲/i;

// 全国连锁（不做拓新），按店名匹配。这里只随手列几个大众熟知的品牌作示例，部署时按需要自行维护
export const CHAIN = new RegExp([
  "示例连锁", // 示例数据用
  "瑞幸|luckin|星巴克|starbucks|库迪|cotti",
  "蜜雪冰城|喜茶|奈雪|古茗|茶百道|霸王茶姬",
  "好利来|麦当劳|肯德基|kfc|必胜客",
].join("|"), "i");

export function bizOf(p: AmapPoi, kwIds: Set<string>): BizType | null {
  const codes = p.typecode.split("|");
  if (codes.some((c) => c.startsWith("0505"))) return "coffee";
  const first = codes[0] ?? "";
  for (const [k, pre] of BIZ) if (pre.some((x) => first.startsWith(x))) return k;
  // 轻餐类型码：只有店名带咖啡字样才留下、算咖啡；关键词搜到的酒店大堂吧、简餐店不要
  if (MEAL.some((x) => first.startsWith(x))) return COFFEE_NAME.test(p.name) ? "coffee" : null;
  // 关键词“咖啡”带出来的其他大类：书吧、农场、猫咖、类型只记“餐饮相关”的咖啡店
  if (kwIds.has(p.id) || COFFEE_NAME.test(p.name)) return "coffee";
  return null;
}

/** 品牌显示名：括号前的部分 */
export function brandOf(name: string) {
  return name.split(/[（(]/)[0]!.trim() || name;
}

/** 品牌比对键：英文品牌取开头的字母串，中文取前 4 个字；忽略 coffee / 咖啡 等字样 */
export function brandKey(name: string) {
  const s = brandOf(name).toLowerCase().replace(/\s|coffee|caf[eé]|咖啡|·|&/g, "");
  const m = /^[a-z0-9%'.]+/.exec(s);
  return m && m[0].length >= 3 ? m[0] : Array.from(s).slice(0, 4).join("");
}

/** 同品牌：比对键互为前缀、都 ≥3 个字符 */
export const sameBrand = (a: string, b: string) =>
  a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a));

export function lngLat(p: AmapPoi): [number, number] {
  const [x, y] = p.location.split(",").map(Number);
  return [x!, y!];
}

/** 高德在店名后标“(暂停营业)” */
export const isPaused = (name: string) => /暂停营业|停业/.test(name);
