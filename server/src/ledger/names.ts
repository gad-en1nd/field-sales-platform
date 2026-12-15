/** 客户名与地址的规范化。 */

/**
 * 客户名的比对键：忽略大小写、空白、括号与连接符、“店/店铺”“咖啡/coffee/cafe”字样，
 * 以及“2–3 字人名 + 转”的代付前缀（如“张三转某某食品有限公司”）。
 */
export function nameKey(n: string) {
  let s = n.toLowerCase().replace(/\s+/g, "");
  s = s.replace(/^[一-龥]{2,3}转(?!客户$)/, "");
  return s.replace(/[（()）\-—_/·]|店铺|店|咖啡|coffee|cafe|café/g, "");
}

/** 二批按公司合并：“公司-联系人”（联系人 1–3 个汉字或带先生/小姐/女士）并到公司名，只对二批用 */
const PERSON = /^(?:[一-龥]{1,3}|.*(先生|小姐|女士))$/;
export function resaleCompany(n: string) {
  const i = n.indexOf("-");
  if (i < 0) return n;
  const head = n.slice(0, i).trim(), tail = n.slice(i + 1).trim();
  return PERSON.test(tail) ? head : n;
}

const PROVINCES = "广东|广西|湖北|湖南|安徽|四川|贵州|云南|江苏|浙江|福建|江西|陕西|河南|河北|山东|山西|辽宁|吉林|黑龙江|甘肃|海南";
const RE_PROV = new RegExp(`^(${PROVINCES})(?:市(?=.+市)|(?!市))`);

/** “某某省样本市示范区” → ["样本市", "示范区"]；没有城市的返回 ["", ""] */
export function parseArea(raw: string | null | undefined): [string, string] {
  let a = (raw ?? "").trim().replace(/^.+?(省|自治区)/, "");
  // 兼容几种不规范写法：省名不带“省”、省名误写成“市”、直辖市写两遍
  a = a.replace(RE_PROV, "");
  a = a.replace(/^(北京|上海|天津|重庆)(?=\1市)/, "");
  a = a.replace(/^[一-龥]{2,4}州(?=[一-龥]{2,4}市)/, ""); // 自治州：“示范州样本市”
  const m = /^(.{2,6}?市)(.{1,8}?(?:区|县|市))?/.exec(a);
  return m ? [m[1]!, m[2] ?? ""] : ["", ""];
}
