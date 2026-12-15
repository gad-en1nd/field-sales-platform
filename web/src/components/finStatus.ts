// 客户采购的供货状态：一家只归一个，图和筛选共用；颜色沿用经营画像（红只给保供预警，橙只给异常，蓝是强调）
import type { FinRow } from "@/components/FinCard.vue";

export const FIN_ST = [
  { k: "warn", n: "保供预警", c: "var(--t-red)" },
  { k: "drop", n: "用量下滑", c: "var(--t-org)" },
  { k: "boost", n: "增强", c: "var(--blue)" },
  { k: "stable", n: "稳定维护", c: "#adcbdd" },
  { k: "few", n: "订货少", c: "#b2b1af" },
] as const;
/** 保供预警 > 用量下滑 > 增强 > 稳定维护 > 订货少（未判断） */
export const stOf = (r: Pick<FinRow, "fl">) => (["warn", "drop", "boost", "stable"] as const).find((k) => r.fl.includes(k)) ?? "few";
