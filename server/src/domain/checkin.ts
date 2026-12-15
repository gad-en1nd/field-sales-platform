// 打卡判定与拜访结果回流。纯函数：路由把事实取齐后交给这里算，前端的提交前预判用同一套阈值。
import { meters } from "./report.ts";

export type Rules = {
  radius: number; accMax: number; tripKm: number; tripKmh: number; photoMin: number; lateHours: number; cooldownDays: number;
};
type Pt = { lng: number; lat: number };

export const DAY_MS = 86_400_000;
/** 写在代码里的打卡时间界限（演示值）：手机时间最多超前多少、照片最多早于打卡几天、离线打卡最多补传几天内的、时差最多记多少 */
export const FUTURE_TOLERANCE_MS = 5 * 60_000;
export const PHOTO_MAX_AGE_DAYS = 5;
export const BACKFILL_DAYS = 20;
export const CLOCK_SKEW_MAX_MS = 12 * 3600_000;
/** 算折算时速时，两次打卡至少按隔这么多秒算（演示值） */
const TRIP_MIN_SECONDS = 15;

export function abnormalPhotoTime(takenAt: Date | null, deviceTime: Date, serverTime: Date) {
  return takenAt !== null && (takenAt.getTime() - serverTime.getTime() > FUTURE_TOLERANCE_MS
    || deviceTime.getTime() - takenAt.getTime() > PHOTO_MAX_AGE_DAYS * DAY_MS);
}

/**
 * 进待复核的原因。可以同时有多条：
 * 无定位；距离异常（>radius 米）；定位不准（精度 >accMax 米）；行程异常（和本人上一次打卡相距 >tripKm 公里且折算时速 >tripKmh）；
 * 照片时间不符（拍摄时间和打卡时间差 >photoMin 分钟，或读不到拍摄时间）；补传过晚（服务器收到时比打卡晚 >lateHours 小时）。
 */
export function reviewFlags(x: {
  fix: (Pt & { accuracy: number | null }) | null; store: Pt; deviceTime: Date; serverTime: Date;
  prev: { at: Date; pt: Pt } | null; photos: { takenAt: Date | null }[]; rules: Rules;
}) {
  const f: string[] = [], r = x.rules;
  const dist = x.fix ? meters([x.fix.lng, x.fix.lat], [x.store.lng, x.store.lat]) : null;
  if (!x.fix) f.push("无定位");
  else {
    if (dist! > r.radius) f.push("距离异常");
    if (x.fix.accuracy == null || x.fix.accuracy > r.accMax) f.push("定位不准");
  }
  if (x.prev) {
    const here = x.fix ?? x.store;
    const km = meters([x.prev.pt.lng, x.prev.pt.lat], [here.lng, here.lat]) / 1000;
    const h = Math.max(Math.abs(x.deviceTime.getTime() - x.prev.at.getTime()) / 3600_000, TRIP_MIN_SECONDS / 3600);
    if (km > r.tripKm && km / h > r.tripKmh) f.push("行程异常");
  }
  if (x.photos.some((p) => !p.takenAt || Math.abs(p.takenAt.getTime() - x.deviceTime.getTime()) > r.photoMin * 60_000)) f.push("照片时间不符");
  if (x.photos.some((p) => abnormalPhotoTime(p.takenAt, x.deviceTime, x.serverTime))) f.push("拍摄时间异常");
  if (x.deviceTime.getTime() - x.serverTime.getTime() > FUTURE_TOLERANCE_MS) f.push("设备时间超前");
  if (x.serverTime.getTime() - x.deviceTime.getTime() > r.lateHours * 3600_000) f.push("补传过晚");
  return { flags: f, distanceM: dist == null ? null : Math.round(dist) };
}

/** 未合作门店的拜访结果，已合作客户只问见没见到 */
export const RES_NEW = ["meet_yes", "meet_no", "absent", "refused", "follow", "closed"] as const;
export const RES_CUST = ["c_met", "c_absent"] as const;
/** 见到负责人的未合作门店：清单里称呼、联系方式、现用牛奶必填 */
export const MEET_NEW = ["meet_yes", "meet_no", "follow"];
export const REQUIRED_WHEN_MET = [["contact_name", "负责人称呼"], ["contact", "微信或联系方式"], ["milk", "现用牛奶"]] as const;
/** ① 保供见到负责人时必选的断档原因 */
export const GAP_REASONS = ["库存还够", "价格", "服务", "转用他家", "暂停营业", "已关店", "其他"] as const;

/** 跟进周期（演示值）。shared/checkin.ts 有同一份给前端提示用，要一起改 */
export const FOLLOW = {
  /** 保供客户拜访后几天内不再派 */ supplyRevisit: 10,
  /** 增强客户拜访后几天内不再派 */ boostRevisit: 20,
  /** 有意向、没约日期的，几天后再去 */ meetAgain: 10,
  /** 暂无意向 */ noInterest: 21,
  /** 明确拒绝 */ refused: 60,
  /** 连续几次没见到负责人改用长冷却 */ absentStreak: 2,
  /** 长冷却 */ absentLong: 21,
} as const;

/**
 * 打卡后这家店多久不再推。absentBefore：此前（不含今天）连续几次没见到负责人。
 * 有意向、约了下次不冷却（排计划时按约定日或 FOLLOW.meetAgain 天后再出现）；门店已关直接下线，不用冷却；
 * 已合作客户的 ①、② 多久再派由排计划引擎按最近一次拜访算，这里只给其余泳道一个默认冷却。
 */
export function cooldownOf(result: string, absentBefore: number, rules: Pick<Rules, "cooldownDays">): { days: number; reason: "拜访结果" | "拒绝" | "连续没见到" } | null {
  switch (result) {
    case "meet_no": return { days: FOLLOW.noInterest, reason: "拜访结果" };
    case "refused": return { days: FOLLOW.refused, reason: "拒绝" };
    case "absent": return absentBefore + 1 >= FOLLOW.absentStreak ? { days: FOLLOW.absentLong, reason: "连续没见到" } : { days: rules.cooldownDays, reason: "拜访结果" };
    case "c_met": case "c_absent": return { days: rules.cooldownDays, reason: "拜访结果" };
    default: return null;
  }
}

/** 提交后给销售看的一句话 */
export function afterText(result: string, o: { lane: string | null; gapReason: string | null; promisedDate: string | null; absentBefore: number; cooldownDays: number }) {
  if (result === "c_met" || result === "c_absent") {
    if (o.gapReason === "已关店") return "标为流失，运营会看到流失原因";
    if (o.lane === "1") return `保供信号由账本决定，打卡不能消除；信号还在就 ${FOLLOW.supplyRevisit} 天后再派`;
    if (o.lane === "2") return `${FOLLOW.boostRevisit} 天内不再派`;
    return `${o.cooldownDays} 天内不再推`;
  }
  if (result === "absent") { const n = o.absentBefore + 1; return n >= FOLLOW.absentStreak ? `连续 ${n} 次没见到负责人，冷却 ${FOLLOW.absentLong} 天` : `冷却 ${o.cooldownDays} 天（连续第 ${n} 次没见到）`; }
  return ({
    meet_yes: `跟进中，${FOLLOW.meetAgain} 天后再出现`, meet_no: `冷却 ${FOLLOW.noInterest} 天`, refused: `冷却 ${FOLLOW.refused} 天`,
    closed: "门店直接下线、退出候选，不等月度更新（运营可在月度更新里撤销）",
    follow: `跟进中，排进${o.promisedDate ? ` ${o.promisedDate} ` : "约定日"}所在那周的最前`,
  } as Record<string, string>)[result] ?? "";
}

/** 点在不在多边形里（区界是 [经度, 纬度] 的环，第一个环是外圈，其余是洞） */
export function inRings(pt: [number, number], rings: [number, number][][]) {
  const inside = (ring: [number, number][]) => {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  return rings.length > 0 && inside(rings[0]!) && !rings.slice(1).some(inside);
}

/** 区界可能是多块（多个外圈）：任意一块含这个点就算 */
export const inBoundary = (pt: [number, number], boundary: [number, number][][]) => boundary.some((ring) => inRings(pt, [ring]));

/** 上报新店时，多少米内的相近门店要提示（演示值） */
export const SIMILAR_STORE_M = 150;

/** 门店名粗比对：去掉空白和“店”“咖啡”这些常见字后互相包含 */
export function similarName(a: string, b: string) {
  const k = (s: string) => s.replace(/[\s·()（）\-—_]/g, "").replace(/(咖啡|coffee|cafe|店)$/i, "").toLowerCase();
  const x = k(a), y = k(b);
  return !!x && !!y && (x.includes(y) || y.includes(x));
}
