/**
 * 账本清洗用的人工名单。仓库里放的全是虚构示例，用来说明格式和跑测试；
 * 部署时按实际对账单替换这个文件（真实名单含客户信息，不要提交到公开仓库），改完重跑 import:ledger。
 * 值是备注；非空 = 待复核或有说明。
 */

/** 内部往来：分公司、自有主体、自用、展会 */
export const INTERNAL: Record<string, string> = {
  示例分公司: "自有主体之间调货",
  示例展会: "",
  内部自用: "",
};

/** 二批：把货原样转卖的客户 */
export const RESALE: Record<string, string> = {
  示例供应链有限公司: "含终端写法“示例供应链门店”",
  "示例批发-甲先生": "", 示例批发: "",
  示例配送: "配送公司；含各种带前后缀的写法",
};

/** 写法规则合并不了的同一客户（人工确认）：旧写法 → 新写法 */
export const ALIAS: Record<string, string> = {
  示例供应链: "示例供应链有限公司",
  样品咖啡管: "样品咖啡馆", // 错别字
};

/** 一组写法合成一个客户（按正则，在 ALIAS 之后按顺序套） */
export const ALIAS_RE: [RegExp, string][] = [
  [/示例连锁奶茶/, "示例连锁奶茶"],
  [/示例配送/, "示例配送"],
];

/** 连锁账户：品牌为自家门店统一采购，算终端 */
export const CHAIN_ACCOUNT = new Set(["示例连锁奶茶"]);

/** 账套改过名的：新写法 → 统一用的账套名 */
export const ACCOUNT_FIX: Record<string, string> = { 示范: "示例" };

/** 大类新旧写法 */
export const CATEGORY_FIX: Record<string, string> = {
  乳制品: "奶制品", 咖啡豆: "咖啡熟豆",
};

/** 表里没填分类、历史上也查不到的产品：人工指定 */
export const PRODUCT_CATEGORY: Record<string, string> = {
  示例糖浆: "辅料",
};

/** 品类四类：牛奶、咖啡（熟豆 + 生豆）、辅料、其他 */
export const CAT4 = ["milk", "coffee", "aux", "other"] as const;
export type Cat4 = (typeof CAT4)[number];
export const cat4Of = (category: string): Cat4 =>
  category === "奶制品" ? "milk" : category === "咖啡熟豆" || category === "咖啡生豆" ? "coffee" : category === "辅料" ? "aux" : "other";

/** 账套名 → 收货城市写法（parseArea 的结果） */
export const ACCOUNT_CITY: Record<string, string> = { 示例: "示例市", 乙城: "乙城市", 丙城: "丙城市" };

/** 客户名为空的行 */
export const BLANK_CUSTOMER = "（未填客户名）";
