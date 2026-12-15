import { describe, expect, it } from "vitest";
import {
  type Actor, canCheckin, canDoOps, canEditCheckin, canEditConfig, canGrantRoles, canManageAccount, canReportStore,
  canViewCheckin, canViewContact, canViewSalesData, canViewStore, OPS_ACTIONS, visitScope,
} from "../src/access/policy.ts";

// 权限矩阵逐格测（纯判断，不查库）。城市 1 = 示例（已上线），城市 2 = 未上线 / 别的城市。
// 区县 11 = 销售甲的片区，12 = 别人的片区。
const SL = 1, OTHER = 2;
const sales: Actor = { userId: 1, roleId: 1, role: "sales", cityIds: [SL], salespersonId: 100, ownDistrictIds: [11] };
const ops: Actor = { userId: 2, roleId: 2, role: "city_ops", cityIds: [SL], salespersonId: null, ownDistrictIds: [] };
const hq: Actor = { userId: 3, roleId: 3, role: "hq_admin", cityIds: [SL, OTHER], salespersonId: null, ownDistrictIds: [] };

const mine = { cityId: SL, districtId: 11 };
const others = { cityId: SL, districtId: 12 };
const elsewhere = { cityId: OTHER, districtId: 21 };
const now = new Date("2025-11-05T10:00:00+08:00");
const myRun = { salespersonId: 100, deviceTime: new Date("2025-11-05T09:00:00+08:00"), serverTime: new Date("2025-11-05T09:00:00+08:00") };
const theirRun = { ...myRun, salespersonId: 200 };

describe("看门店、地图、账本金额、品类、财务信息页", () => {
  it("销售、运营看本城全部（不做金额权限）", () => {
    for (const a of [sales, ops]) {
      expect(canViewStore(a, mine)).toBe(true);
      expect(canViewStore(a, others)).toBe(true);
      expect(canViewStore(a, elsewhere)).toBe(false);
    }
  });
  it("总部看所有已上线城市", () => expect(canViewStore(hq, elsewhere)).toBe(true));
});

describe("看拜访记录、门头照、录音", () => {
  it("销售：自己片区的店全看（含交接前别人跑的）", () => {
    expect(visitScope(sales, mine)).toBe("all");
    expect(canViewCheckin(sales, mine, theirRun)).toBe(true);
  });
  it("销售：不在自己片区的店只看自己跑的（片区交接后也一样）", () => {
    expect(visitScope(sales, others)).toBe("own");
    expect(canViewCheckin(sales, others, myRun, now, now)).toBe(true);
    expect(canViewCheckin(sales, others, myRun)).toBe(false);
    expect(canViewCheckin(sales, others, theirRun)).toBe(false);
  });
  it("运营本城全部、总部所有城市", () => {
    expect(canViewCheckin(ops, others, theirRun)).toBe(true);
    expect(canViewCheckin(ops, elsewhere, theirRun)).toBe(false);
    expect(canViewCheckin(hq, elsewhere, theirRun)).toBe(true);
  });
});

describe("看门店档案里的联系方式", () => {
  it("销售只限自己片区；交接出去的店，自己跑的也不显示", () => {
    expect(canViewContact(sales, mine)).toBe(true);
    expect(canViewContact(sales, others)).toBe(false);
  });
  it("运营本城、总部所有", () => {
    expect(canViewContact(ops, others)).toBe(true);
    expect(canViewContact(ops, elsewhere)).toBe(false);
    expect(canViewContact(hq, elsewhere)).toBe(true);
  });
});

describe("打卡、录音、填清单、上报新店", () => {
  it("打卡只限销售、只限自己片区", () => {
    expect(canCheckin(sales, mine)).toBe(true);
    expect(canCheckin(sales, others)).toBe(false);
    expect(canCheckin(ops, mine)).toBe(false); // 运营要跑店得另开销售身份
    expect(canCheckin(hq, mine)).toBe(false);
  });
  it("上报新店不限片区，只有销售", () => {
    expect(canReportStore(sales, SL)).toBe(true);
    expect(canReportStore(ops, SL)).toBe(false);
    expect(canReportStore(hq, SL)).toBe(false);
  });
});

describe("当天改自己的拜访结果、备注、清单", () => {
  it("只能改自己的、只能当天（上海时区）", () => {
    expect(canEditCheckin(sales, myRun, now)).toBe(true);
    expect(canEditCheckin(sales, theirRun, now)).toBe(false);
    expect(canEditCheckin(sales, myRun, new Date("2025-11-06T00:30:00+08:00"))).toBe(false);
    expect(canEditCheckin(ops, myRun, now)).toBe(false);
  });
});

describe("看路线、日记录、周报", () => {
  it("销售看自己、运营看本城所有人、总部看所有人", () => {
    expect(canViewSalesData(sales, { id: 100, cityId: SL })).toBe(true);
    expect(canViewSalesData(sales, { id: 200, cityId: SL })).toBe(false);
    expect(canViewSalesData(ops, { id: 200, cityId: SL })).toBe(true);
    expect(canViewSalesData(ops, { id: 300, cityId: OTHER })).toBe(false);
    expect(canViewSalesData(hq, { id: 300, cityId: OTHER })).toBe(true);
  });
});

describe("排计划、复核、片区、月度更新、导入、匹配", () => {
  it.each(OPS_ACTIONS)("%s：销售不能，运营本城，总部所有城市", (action) => {
    expect(canDoOps(sales, action, SL)).toBe(false);
    expect(canDoOps(ops, action, SL)).toBe(true);
    expect(canDoOps(ops, action, OTHER)).toBe(false);
    expect(canDoOps(hq, action, OTHER)).toBe(true);
  });
});

describe("账号：新建、停用、改角色", () => {
  it("运营只管本城销售", () => {
    expect(canManageAccount(ops, [{ role: "sales", cityId: SL }])).toBe(true);
    expect(canManageAccount(ops, [{ role: "sales", cityId: OTHER }])).toBe(false);
    expect(canManageAccount(ops, [{ role: "city_ops", cityId: SL }])).toBe(false);
    expect(canManageAccount(ops, [{ role: "sales", cityId: SL }, { role: "city_ops", cityId: SL }])).toBe(false);
    expect(canManageAccount(ops, [{ role: "hq_admin", cityId: null }])).toBe(false);
  });
  it("开号、加身份：运营能给本城销售和本城运营，不能给总部和别的城市", () => {
    expect(canGrantRoles(ops, [{ role: "city_ops", cityId: SL }])).toBe(true);
    expect(canGrantRoles(ops, [{ role: "sales", cityId: SL }, { role: "city_ops", cityId: SL }])).toBe(true);
    expect(canGrantRoles(ops, [{ role: "city_ops", cityId: OTHER }])).toBe(false);
    expect(canGrantRoles(ops, [{ role: "hq_admin", cityId: null }])).toBe(false);
    expect(canGrantRoles(ops, [])).toBe(false);
    expect(canGrantRoles(sales, [{ role: "sales", cityId: SL }])).toBe(false);
    expect(canGrantRoles(hq, [{ role: "hq_admin", cityId: null }])).toBe(true);
  });
  it("总部管所有人，销售谁也管不了", () => {
    expect(canManageAccount(hq, [{ role: "hq_admin", cityId: null }])).toBe(true);
    expect(canManageAccount(sales, [{ role: "sales", cityId: SL }])).toBe(false);
  });
});

describe("改清单模板、阈值、泳道规则", () => {
  it("只有总部管理员", () => {
    expect(canEditConfig(hq)).toBe(true);
    expect(canEditConfig(ops)).toBe(false);
    expect(canEditConfig(sales)).toBe(false);
  });
});

describe("未上线城市", () => {
  it("cityIds 为空的身份什么城市都看不到", () => {
    const parked: Actor = { ...ops, cityIds: [] };
    expect(canViewStore(parked, mine)).toBe(false);
    expect(canDoOps(parked, "plan.manage", SL)).toBe(false);
  });
});
