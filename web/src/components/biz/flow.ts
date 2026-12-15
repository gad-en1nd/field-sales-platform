// 经营画像两张图共用的数据形状与状态定义
export type FlowCustomer = {
  code: string; name: string; district: string | null; biz: string | null; store: string | null;
  states: string[]; amounts: number[]; last: string;
  box: number | null; nonMilk: number | null; mAmt: number | null; milkOnly: boolean;
};
export type Flow = { end: string | null; streak: number; months: string[]; medBox: number | null; customers: FlowCustomer[] };

/** 显示顺序；账本里的“断档”在界面上统一叫保供预警 */
export const STATES = [
  { k: "连续订货", n: "连续订货", c: "var(--blue)" },
  { k: "用量下滑", n: "用量下滑", c: "var(--t-org)" },
  { k: "断档", n: "保供预警", c: "var(--t-red)" },
  { k: "偶发订货", n: "偶发订货", c: "#adcbdd" },
  { k: "未订货", n: "未订货", c: "#a4a3a0" },
  { k: "尚未合作", n: "尚未合作", c: "var(--t-gry-bg)" },
] as const;
export const stateName = (k: string) => STATES.find((s) => s.k === k)?.n ?? k;
export const monthName = (m: string) => `${+m.slice(5)} 月`;
