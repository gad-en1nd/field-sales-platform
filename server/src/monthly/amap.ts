// 月度重采：按区县区界逐区起步，类型码一轮 + 关键词“咖啡”一轮，
// 一格翻满 200 条就切四格。每次请求的原始响应按月份缓存到 data/raw/<地点>/<YYYY-MM>/，同月重跑走缓存、不重复扣调用。
// Key 从环境变量 AMAP_WEB_KEY 或 ~/.config/fieldops/amap.env 读，不打印；开了数字签名的再配 AMAP_WEB_SECRET。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import type { AmapPoi } from "../domain/storeRules.ts";

const API = "https://restapi.amap.com/v5/place/polygon";
const TEXT_API = "https://restapi.amap.com/v5/place/text";
const PAGE = 25, CAP = 200;
export const PAN = ["050500", "050600", "050700", "050800", "050900"];

/** 遇到就停：配额用完、Key 不对等（10044 当日配额用完，第二天续跑） */
export class AmapStop extends Error {
  /** 给页面看的说法：固定文案 + 错误码，不带高德返回的原文 */
  constructor(message: string, readonly publicMessage = message) { super(message); }
}
const AMAP_HINT: Record<string, string> = {
  "10001": "Key 不对", "10003": "今天的调用额度用完了", "10044": "今天的调用额度用完了",
  "10005": "服务器 IP 不在 Key 的白名单里", "10009": "Key 的平台类型不对（要 Web 服务）", "10012": "Key 没有这项权限",
};
const amapCode = (code?: string) => /^\d{5}$/.test(code ?? "") ? code! : "未知";
const amapPublic = (code?: string) => `高德返回错误码 ${amapCode(code)}${AMAP_HINT[code ?? ""] ? `（${AMAP_HINT[code!]}）` : ""}`;

function creds() {
  const env: Record<string, string | undefined> = { ...process.env };
  const f = `${homedir()}/.config/fieldops/amap.env`;
  if (existsSync(f)) for (const line of readFileSync(f, "utf8").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0 && !env[line.slice(0, i).trim()]) env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  if (!env.AMAP_WEB_KEY) throw new AmapStop("服务器上没有配高德 Key（AMAP_WEB_KEY）");
  return { key: env.AMAP_WEB_KEY, secret: env.AMAP_WEB_SECRET };
}
const signed = (p: Record<string, string>, secret?: string) => !secret ? p
  : { ...p, sig: createHash("md5").update(Object.keys(p).sort().map((k) => `${k}=${p[k]}`).join("&") + secret).digest("hex") };

export type Fetcher = (params: Record<string, string>) => Promise<{ status?: string; infocode?: string; info?: string; pois?: AmapPoi[] }>;

/** 带月缓存和预算的客户端；fetcher 可替换（测试用假的） */
export class AmapClient {
  calls = 0; hits = 0;
  constructor(private cache: string, private budget: number, private fetcher?: Fetcher) { mkdirSync(cache, { recursive: true }); }
  async get(params: Record<string, string>) {
    const sig = createHash("md5").update(JSON.stringify(params, Object.keys(params).sort())).digest("hex");
    const f = `${this.cache}/${sig}.json`;
    if (existsSync(f)) { this.hits++; return JSON.parse(readFileSync(f, "utf8")) as { pois?: AmapPoi[] }; }
    if (this.calls >= this.budget) throw new AmapStop(`本次调用预算 ${this.budget} 次用完`);
    let data: Awaited<ReturnType<Fetcher>> = {};
    for (let attempt = 0; attempt < 4; attempt++) {
      try { data = await (this.fetcher ?? realFetch)(params); }
      catch (e) { if (e instanceof AmapStop) throw e; await sleep(2000 + attempt * 2000); continue; } // 没配 Key 这类不重试，原因原样报出去
      this.calls++;
      if (data.status === "1") break;
      if (["10004", "10014", "10019", "10020", "10021"].includes(data.infocode ?? "")) { await sleep(1000 + attempt * 1000); continue; } // 超 QPS，稍后重试
      throw new AmapStop(`高德返回错误 ${data.infocode} ${data.info}`, amapPublic(data.infocode));
    }
    if (data.status !== "1") throw new AmapStop(`重试后仍失败：${data.infocode ?? ""} ${data.info ?? "网络错误"}`, data.infocode ? `重试后仍失败，${amapPublic(data.infocode)}` : "连不上高德，重试后仍失败");
    if (!this.fetcher) await sleep(340); // 个人认证默认 QPS 低
    writeFileSync(f, JSON.stringify(data));
    return data;
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let cred: ReturnType<typeof creds> | null = null;
const realFetch: Fetcher = async (params) => {
  cred ??= creds();
  const { _api, ...rest } = params; // _api=text：关键字搜索（人工处理的单店搜索）；默认多边形搜索
  const q = new URLSearchParams(signed({ ...rest, key: cred.key }, cred.secret));
  const r = await fetch(`${_api === "text" ? TEXT_API : API}?${q}`, { signal: AbortSignal.timeout(15000) });
  return r.json() as Promise<{ status?: string }>;
};

type Rect = [number, number, number, number]; // 左上 x、y，右下 x、y
type Rings = [number, number][][];
function inside(x: number, y: number, rings: Rings) {
  let hit = false;
  for (const r of rings) for (let i = 0; i < r.length; i++) {
    const [ax, ay] = r[i]!, [bx, by] = r[(i + 1) % r.length]!;
    if ((ay > y) !== (by > y) && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) hit = !hit;
  }
  return hit;
}
/** 格子与区界是否相交（近似：区界顶点落在格内，或格子四角、中心落在区内） */
function touches([x1, y1, x2, y2]: Rect, rings: Rings) {
  if (rings.some((r) => r.some(([x, y]) => x1 <= x && x <= x2 && y2 <= y && y <= y1))) return true;
  return ([[x1, y1], [x2, y1], [x1, y2], [x2, y2], [(x1 + x2) / 2, (y1 + y2) / 2]] as const).some(([x, y]) => inside(x, y, rings));
}
export const bboxOf = (rings: Rings): Rect => {
  const xs = rings.flat().map((p) => p[0]), ys = rings.flat().map((p) => p[1]);
  return [Math.min(...xs), Math.max(...ys), Math.max(...xs), Math.min(...ys)];
};

async function cell(cl: AmapClient, rect: Rect, q: { types?: string; keywords?: string }, depth: number, out: Map<string, AmapPoi>, rings: Rings) {
  const [x1, y1, x2, y2] = rect;
  if (!touches(rect, rings)) return;
  const got: AmapPoi[] = [];
  for (let page = 1; page <= CAP / PAGE; page++) {
    const p: Record<string, string> = { polygon: `${x1.toFixed(6)},${y1.toFixed(6)}|${x2.toFixed(6)},${y2.toFixed(6)}`, page_size: String(PAGE), page_num: String(page), show_fields: "business,photos" };
    if (q.types) p.types = q.types;
    if (q.keywords) p.keywords = q.keywords;
    const pois = (await cl.get(p)).pois ?? [];
    got.push(...pois);
    if (pois.length < PAGE) break;
  }
  // 实测大格子没到 200 条也会少给，所以翻满就细分
  if (got.length >= CAP && depth < 12) {
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    for (const r of [[x1, y1, mx, my], [mx, y1, x2, my], [x1, my, mx, y2], [mx, my, x2, y2]] as Rect[]) await cell(cl, r, q, depth + 1, out, rings);
  } else for (const p of got) if (!out.has(p.id)) out.set(p.id, p);
}

/**
 * 采一座城：每个区县两轮（类型码、关键词“咖啡”）。返回去重后、落在这些区县里的 POI 和关键词那一轮的 id（判业态用）。
 * 预算或配额用完时抛 AmapStop，已采到的都在缓存里，下次续跑不重复扣。
 */
export async function collect(cl: AmapClient, districts: { adcode: string; boundary: Rings }[], onProgress?: (n: number, total: number) => void) {
  const pois = new Map<string, AmapPoi>(), kw = new Map<string, AmapPoi>();
  let n = 0;
  for (const d of districts) {
    await cell(cl, bboxOf(d.boundary), { types: PAN.join("|") }, 0, pois, d.boundary);
    onProgress?.(++n, districts.length * 2);
    await cell(cl, bboxOf(d.boundary), { keywords: "咖啡" }, 0, kw, d.boundary);
    onProgress?.(++n, districts.length * 2);
  }
  const codes = new Set(districts.map((d) => d.adcode));
  for (const [id, p] of kw) if (!pois.has(id)) pois.set(id, p);
  return { pois: [...pois.values()].filter((p) => codes.has(String(p.adcode ?? ""))), kwIds: new Set(kw.keys()) };
}

/** 人工处理：按关键字搜一家店。限本城或收货区县，最多 10 条；同月同关键字走缓存不重复扣调用 */
export async function searchShop(cl: AmapClient, keyword: string, region: string) {
  const r = await cl.get({ _api: "text", keywords: keyword, region, city_limit: "true", page_size: "10", page_num: "1", show_fields: "business,photos" });
  // 找不到店时高德会回一条“省市区 + 关键词”的占位结果：没有 POI ID、没有类型，不是真门店，不给运营选
  return (r.pois ?? []).filter((p) => !!p.id);
}
