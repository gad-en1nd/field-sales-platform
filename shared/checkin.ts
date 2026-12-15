// 销售端打卡的选项与提交前预判。后端在 server/src/domain/checkin.ts 有同一套（服务端不引 shared），
// 以后端判定为准；这里只给销售提交前看“会不会进待复核”“提交后会怎样”。改一处要两处一起改。

/** ① 保供见到负责人时必选的断档原因 */
export const GAP_REASONS = ["库存还够", "价格", "服务", "转用他家", "暂停营业", "已关店", "其他"] as const;
/** 见到负责人的未合作门店：清单里称呼、联系方式、现用牛奶必填 */
export const MEET_NEW = ["meet_yes", "meet_no", "follow"];
export const REQUIRED_WHEN_MET = ["contact_name", "contact", "milk"];
/** 清单的选项；现用牛奶的选项读运营维护的品牌字典 */
/** 每人每天名额的上限（演示值）；服务端在 domain/settings.ts 有同名的一份，一起改 */
export const QUOTA_MAX = 25;
export const VOL_OPTS = ["≤5 箱", "6–10 箱", "11–20 箱", ">20 箱", "不清楚"];
export const NEED_OPTS = ["价格", "账期", "配送频次", "试用装", "新品", "辅料", "设备", "暂无"];
export const FORM_KIND: Record<string, { group: "profile" | "visit"; kind: "text" | "one" | "multi"; ph?: string }> = {
  contact_name: { group: "profile", kind: "text", ph: "如 王老板、李店长" },
  contact: { group: "profile", kind: "text", ph: "微信号、手机号等" },
  milk: { group: "profile", kind: "multi" },
  vol: { group: "profile", kind: "one" },
  src: { group: "profile", kind: "text", ph: "从哪里进货" },
  need: { group: "visit", kind: "multi" },
};
/** 上报新店的业态 */
export const BIZ4 = [["coffee", "咖啡"], ["tea", "茶饮"], ["bakery", "烘焙甜品"], ["other", "其他"]] as const;

export type Rules = { radius: number; accMax: number; photoMin: number; lateHours: number; cooldownDays: number; autoDays: number };

/** 提交前预判（后端还会加行程异常、补传过晚） */
export function previewFlags(o: { distanceM: number | null; accuracy: number | null; located: boolean; photoShotAt: string | null; now: number }, r: Rules) {
  const f: string[] = [];
  if (!o.located) f.push("无定位");
  else {
    if ((o.distanceM ?? 0) > r.radius) f.push("距离异常");
    if (o.accuracy == null || o.accuracy > r.accMax) f.push("定位不准");
  }
  if (!o.photoShotAt || Math.abs(new Date(o.photoShotAt).getTime() - o.now) > r.photoMin * 60_000) f.push("照片时间不符");
  return f;
}

/** 跟进周期（演示值）。server/src/domain/checkin.ts 有同一份，以后端为准，要一起改 */
export const FOLLOW = {
  /** 保供客户拜访后几天内不再派 */ supplyRevisit: 10,
  /** 增强客户拜访后几天内不再派 */ boostRevisit: 20,
  /** 有意向、没约日期的，几天后再去 */ meetAgain: 10,
  /** 暂无意向 */ noInterest: 21,
  /** 明确拒绝 */ refused: 60,
  /** 连续几次没见到负责人改用长冷却 */ absentStreak: 2,
  /** 长冷却 */ absentLong: 21,
} as const;

/** 提交后这家店会怎样（与后端 afterText 一致） */
export function afterText(result: string, o: { lane: string | null; gapReason: string | null; promisedDate: string | null; cooldownDays: number }) {
  if (result === "c_met" || result === "c_absent") {
    if (o.gapReason === "已关店") return "标为流失，运营会看到流失原因";
    if (o.lane === "1") return `保供信号由账本决定，打卡不能消除；信号还在就 ${FOLLOW.supplyRevisit} 天后再派`;
    if (o.lane === "2") return `${FOLLOW.boostRevisit} 天内不再派`;
    return `${o.cooldownDays} 天内不再推`;
  }
  return ({
    meet_yes: `跟进中，${FOLLOW.meetAgain} 天后再出现`, meet_no: `冷却 ${FOLLOW.noInterest} 天`, refused: `冷却 ${FOLLOW.refused} 天`, absent: `冷却 ${o.cooldownDays} 天；连续 ${FOLLOW.absentStreak} 次没见到改冷却 ${FOLLOW.absentLong} 天`,
    closed: "门店直接下线、退出候选（运营可在月度更新里撤销）",
    follow: `跟进中，排进${o.promisedDate ? ` ${o.promisedDate} ` : "约定日"}所在那周的最前`,
  } as Record<string, string>)[result] ?? "";
}

/** 做什么、带什么（按泳道给一句提示） */
export function todoOf(lane: string | null, drop = false) {
  const act = lane === "1" ? (drop ? "问清用量下降原因：换品牌 / 生意变差 / 季节" : "先问原因：库存 / 价格 / 服务 / 转他家；不推新品")
    : lane === "2" ? "核实是否从他处补货，争取补足用量" : lane === "3" ? "找已合作门店引荐" : lane === "4" ? "新开的店，抢在别家之前上门"
    : lane === "5" ? "电话预约后上门" : lane === "m" ? "运营手动加入" : "计划外拜访";
  return { act, bring: lane === "4" || lane === "5" ? "奶样" : "—" };
}
