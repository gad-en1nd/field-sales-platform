// 前后端、销售端共用的拜访口径。checkin.result 存的是这里的键。

/** 拜访结果：新店问意向，已合作客户不问意向 */
export const RESULTS = {
  meet_yes: "见到负责人 · 有意向", meet_no: "见到负责人 · 暂无意向", absent: "没见到负责人", refused: "已拒绝",
  follow: "约了下次", closed: "门店已关 / 搬走", c_met: "见到负责人", c_absent: "没见到负责人",
} as const;
export type ResultKey = keyof typeof RESULTS;
export const RES_NEW: ResultKey[] = ["meet_yes", "meet_no", "absent", "refused", "follow", "closed"];
export const RES_CUST: ResultKey[] = ["c_met", "c_absent"];

/** 泳道。只有 ① 保供用红，其余一律中性 */
export const LANE: Record<string, { s: string; n: string }> = {
  "1": { s: "保供预警", n: "保供预警" }, "2": { s: "增强", n: "增强" }, "3": { s: "同品牌", n: "同品牌" },
  "4": { s: "新店", n: "新店" }, "5": { s: "拓新", n: "拓新" }, m: { s: "手动添加", n: "手动添加" },
};

export const DAYN = ["一", "二", "三", "四", "五", "六", "日"];

/**
 * 拜访清单，键与 checkin.answers 一致（称呼、联系方式的键见 server CONTACT_FIELDS）。
 * 完整度 = 填了的项 / 全部项，运营端复核和周报用。以后清单按 form_template 版本走时再从库里取。
 */
export const FORM_FIELDS = [
  { id: "contact_name", n: "负责人称呼" }, { id: "contact", n: "微信或联系方式" }, { id: "milk", n: "现用牛奶" },
  { id: "vol", n: "月用奶量（估）" }, { id: "src", n: "进货渠道" }, { id: "need", n: "需求" },
] as const;
export const filled = (v: unknown) => Array.isArray(v) ? v.length > 0 : !!(v && String(v).trim());
export const fullness = (a: Record<string, unknown> | null | undefined) => a ? FORM_FIELDS.filter((x) => filled(a[x.id])).length / FORM_FIELDS.length : 0;
export const showVal = (v: unknown) => Array.isArray(v) ? v.join("、") : String(v ?? "");

/** 驳回原因（必选），与 server REJECT_REASON 一致 */
export const REJECT_REASON = ["不在店里", "门头照对不上", "重复打卡", "其他"] as const;
