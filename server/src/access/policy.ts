import { ymd } from "../domain/week.ts";
import type { Role } from "../domain/enums.ts";

/**
 * 权限矩阵。整体原则：能看的范围宽，能改的范围窄；改动都进操作日志。
 * 这里只放纯判断，不查库；事实（片区、城市）由 actor.ts 装好传进来，方便逐格测试。
 */

export type Actor = {
  userId: number;
  roleId: number;
  role: Role;
  /** 当前身份能看的城市：已上线（试运行 / 上线）∩ 身份范围；总部 = 所有已上线城市 */
  cityIds: number[];
  /** 销售身份对应的销售档案 */
  salespersonId: number | null;
  /** 销售当前负责的区县（district_owner 里此刻有效的） */
  ownDistrictIds: number[];
};

export type StoreFacts = { cityId: number; districtId: number | null };
export type CheckinFacts = { salespersonId: number; serverTime: Date };

const inCity = (a: Actor, cityId: number) => a.cityIds.includes(cityId);
const isOps = (a: Actor) => a.role === "city_ops" || a.role === "hq_admin";
const ownsDistrict = (a: Actor, s: StoreFacts) =>
  a.role === "sales" && s.districtId !== null && a.ownDistrictIds.includes(s.districtId);

/** 看门店、地图、账本金额、品类、财务信息页：三种身份都看本城全部（不做金额权限） */
export const canViewStore = (a: Actor, s: StoreFacts) => inCity(a, s.cityId);
export const canViewCity = inCity;

/**
 * 看一家店的拜访记录、门头照、录音：
 * 运营 / 总部看本城全部；销售看自己片区的店（含交接前别人跑的），
 * 交接出去的店只能看自己当年跑的那些。
 */
export function visitScope(a: Actor, s: StoreFacts): "all" | "own" | "none" {
  if (!inCity(a, s.cityId)) return "none";
  if (isOps(a)) return "all";
  return ownsDistrict(a, s) ? "all" : "own";
}

export function canViewCheckin(a: Actor, s: StoreFacts, c: { salespersonId: number; deviceTime: Date }, cutoff: Date | null = null, now = new Date()) {
  const scope = visitScope(a, s);
  return scope === "all" || (scope === "own" && cutoff !== null && c.salespersonId === a.salespersonId
    && c.deviceTime < cutoff && ymd(c.deviceTime).slice(0, 4) === ymd(now).slice(0, 4));
}

/** 看门店档案里的联系方式：销售只限自己片区的店；交接出去后自己跑的那些也不显示 */
export const canViewContact = (a: Actor, s: StoreFacts) => inCity(a, s.cityId) && (isOps(a) || ownsDistrict(a, s));

/** 打卡、录音、填清单：只有销售、只能自己片区 */
export const canCheckin = (a: Actor, s: StoreFacts) => inCity(a, s.cityId) && ownsDistrict(a, s);

/** 上报新店：只有销售，不限片区 */
export const canReportStore = (a: Actor, cityId: number) => a.role === "sales" && inCity(a, cityId);

const shanghaiDay = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(d);

/** 当天改自己的拜访结果、备注、清单 */
export const canEditCheckin = (a: Actor, c: CheckinFacts, now = new Date()) =>
  a.role === "sales" && c.salespersonId === a.salespersonId && shanghaiDay(c.serverTime) === shanghaiDay(now);

/** 看路线、日记录、周报：销售看自己，运营看本城所有人，总部看所有人 */
export const canViewSalesData = (a: Actor, sp: { id: number; cityId: number }) =>
  inCity(a, sp.cityId) && (isOps(a) || sp.id === a.salespersonId);

/** 运营级别的操作：城市运营管本城，总部管所有城市，销售都不能 */
export const OPS_ACTIONS = [
  "plan.manage", // 排计划、改名额、跳过、加店、顺路重排
  "checkin.review", // 复核打卡（通过、驳回、撤销驳回）
  "district.assign", // 片区指派与交接
  "monthly.confirm", // 确认待确认项、审核上报新店、撤销报关店
  "ledger.import", // 导入对账单、跑月度更新
  "match.edit", // 客户↔门店匹配
  "brand.edit", // 品牌组改名、调成员
  "milk_brand.edit", // 牛奶品牌字典
  "data.view", // 五个示例数据页
  "fin.note", // 财务信息页的核实结果
] as const;
export type OpsAction = (typeof OPS_ACTIONS)[number];

export const canDoOps = (a: Actor, _action: OpsAction, cityId: number) => isOps(a) && inCity(a, cityId);

/**
 * 账号：新建、停用、改角色。运营只能管本城的销售账号；总部管所有人。
 * target 是这个账号（新建时是要开的）全部身份。
 */
export function canManageAccount(a: Actor, target: { role: Role; cityId: number | null }[]) {
  if (a.role === "hq_admin") return true;
  if (a.role !== "city_ops") return false;
  return target.length > 0 && target.every((t) => t.role === "sales" && t.cityId !== null && inCity(a, t.cityId));
}

/**
 * 开号、加身份时能给出的身份：运营能给本城销售和本城城市运营；总部什么都能给。
 * 只管“给”：给了运营身份的账号，停用、重置密码、再改身份仍只有总部能做（canManageAccount）。
 */
export function canGrantRoles(a: Actor, roles: { role: Role; cityId: number | null }[]) {
  if (a.role === "hq_admin") return true;
  if (a.role !== "city_ops") return false;
  return roles.length > 0 && roles.every((t) => (t.role === "sales" || t.role === "city_ops") && t.cityId !== null && inCity(a, t.cityId));
}

/** 改清单模板、阈值、泳道规则：只有总部管理员 */
export const canEditConfig = (a: Actor) => a.role === "hq_admin";
