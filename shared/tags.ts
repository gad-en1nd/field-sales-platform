// 门店标签的中文名。键与库里 store_tag_month.value 一致。
export const COOP_LABEL: Record<string, string> = {
  coop_multi: "已合作·奶 + 辅料", coop_milk_only: "已合作·只买奶", coop_aux_only: "已合作·只买辅料", coop_other: "已合作·其他品类",
  past_coop: "曾经合作", coop_brand: "同品牌已合作", not_coop: "未合作",
};
export const ACTIVE_COOP = ["coop_multi", "coop_milk_only", "coop_aux_only", "coop_other"];
export const BIZ_LABEL: Record<string, string> = { coffee: "咖啡", tea: "茶饮", bakery: "烘焙甜品" };

/**
 * 门店标签库的标签。src：ledger 账本、poi 公开信息、infer 规则推断、todo 待接入。
 * 键是标签库页面自己的键：合作状态与 COOP_LABEL 同名，past_coop 显示为“曾经合作”。
 */
export const LIB_TAGS: { k: string; label: string; group: string; src: "ledger" | "poi" | "infer" | "todo" }[] = [
  { k: "coop_milk_only", label: "已合作·只买奶", group: "合作状态", src: "ledger" },
  { k: "coop_multi", label: "已合作·奶 + 辅料", group: "合作状态", src: "ledger" },
  { k: "coop_aux_only", label: "已合作·只买辅料", group: "合作状态", src: "ledger" },
  { k: "coop_other", label: "已合作·其他品类", group: "合作状态", src: "ledger" },
  { k: "coop_brand", label: "同品牌已合作", group: "合作状态", src: "ledger" },
  { k: "past_coop", label: "曾经合作", group: "合作状态", src: "ledger" },
  { k: "not_coop", label: "未合作", group: "合作状态", src: "ledger" },
  { k: "vol_s", label: "月用奶 ≤5 箱", group: "用量", src: "ledger" },
  { k: "vol_m", label: "月用奶 6–10 箱", group: "用量", src: "ledger" },
  { k: "vol_l", label: "月用奶 11–20 箱", group: "用量", src: "ledger" },
  { k: "vol_xl", label: "月用奶 >20 箱", group: "用量", src: "ledger" },
  { k: "stable", label: "稳定订货", group: "订货节奏", src: "ledger" },
  { k: "warn", label: "保供预警", group: "订货节奏", src: "ledger" },
  { k: "drop", label: "用量下滑", group: "订货节奏", src: "ledger" },
  { k: "biz_coffee", label: "咖啡", group: "业态", src: "poi" },
  { k: "biz_tea", label: "茶饮", group: "业态", src: "poi" },
  { k: "biz_bakery", label: "烘焙甜品", group: "业态", src: "poi" },
  { k: "single", label: "单店", group: "规模", src: "poi" },
  { k: "local_brand", label: "本地多店", group: "规模", src: "poi" },
  { k: "central_kitchen", label: "中央厨房", group: "规模", src: "ledger" },
  { k: "chain", label: "全国连锁（已合作才列）", group: "规模", src: "poi" },
  { k: "phone", label: "有公开电话", group: "经营活跃", src: "poi" },
  { k: "info_full", label: "信息完整", group: "经营活跃", src: "poi" },
  { k: "new_open", label: "新开 ≤45 天", group: "经营活跃", src: "poi" },
  { k: "scene_office", label: "办公/交通", group: "环境（仅展示）", src: "todo" },
  { k: "scene_mall", label: "商场/商业", group: "环境（仅展示）", src: "todo" },
  { k: "scene_comm", label: "社区", group: "环境（仅展示）", src: "todo" },
  { k: "street", label: "首层/临街", group: "环境（仅展示）", src: "todo" },
];
/** 财务信息页的四个品类（cat4Of 的顺序） */
export const FIN_CATS = ["牛奶", "咖啡", "辅料", "其他"];
