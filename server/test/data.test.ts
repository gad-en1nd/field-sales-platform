import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { Db } from "../src/db/client.ts";
import {
  appUser, brandGroup, checkin, city, customer, customerAlias, customerMonth, customerStore, importBatch, ledgerLine, ledgerPeriod, salesperson, signal, store, storeBrand, storeTagMonth,
} from "../src/db/schema/index.ts";
import { OFFSET_PAY } from "../src/ledger/format.ts";
import { freshDb, login, PHONE } from "./helpers.ts";

// 五个数据页：统计期 = 最近 WINDOW 个月、只算收货在本城的行、三类拆分、经营画像、财务信息（品牌、线索、核实）、标签库、本地门店数据、牛奶品牌
let db: Db, pool: { end(): Promise<void> }, password: string, app: ReturnType<typeof buildApp>;
let S: (typeof store.$inferSelect)[];

describe("数据页", () => {
  beforeAll(async () => {
    ({ db, pool, password } = await freshDb());
    app = buildApp(db);
    const [c] = await db.select().from(city).where(eq(city.code, "SL"));
    S = await db.select().from(store).where(eq(store.cityId, c!.id)).orderBy(store.id).limit(40);
    const nonChain = S.filter((s) => s.scale !== "全国连锁");
    await db.insert(ledgerPeriod).values({ cityId: c!.id, periodEnd: "2025-09-30" });
    const cust = async (code: string, name: string, kind = "终端") =>
      (await db.insert(customer).values({ code, cityId: c!.id, shipCity: "示例市", shipDistrict: "示例南区", canonicalName: name, kind }).returning())[0]!;
    const A = await cust("SL-C-T1", "甲咖啡"), B = await cust("SL-C-T2", "乙咖啡"), R = await cust("SL-C-T3", "某二批", "二批"), I = await cust("SL-C-T4", "示例展会", "内部往来");
    const [b] = await db.insert(importBatch).values({ month: "2025-09", ledgerAccount: "示例", fileName: "t.xlsx", fileSha256: "x", status: "完成" }).returning();
    const line = (cu: { id: number; canonicalName: string }, date: string, category: string, amount: number, o: Partial<typeof ledgerLine.$inferInsert> = {}) => ({
      batchId: b!.id, customerId: cu.id, ledgerAccount: "示例", rawCustomerName: cu.canonicalName, shipCity: "示例市", date, productName: `${category}一号`,
      category, quantity: category === "奶制品" ? 2 : 1, unit: category === "奶制品" ? "箱" : "件", amount, grossProfit: amount * 0.2, ...o,
    });
    await db.insert(ledgerLine).values([
      line(A, "2025-04-10", "奶制品", 999), // 统计期外（5–9 月）
      line(A, "2025-06-10", "奶制品", 300), line(A, "2025-07-10", "奶制品", 300), line(A, "2025-08-10", "辅料", 200), line(A, "2025-09-10", "奶制品", 50),
      line(A, "2025-09-12", "奶制品", -20, { isRefund: true }),
      line(B, "2025-08-01", "奶制品", 400), line(B, "2025-09-01", "奶制品", 400),
      line(R, "2025-08-01", "奶制品", 1000, { grossProfit: 50 }),
      line(I, "2025-09-01", "辅料", 100, { payMethod: OFFSET_PAY }),
      line(A, "2025-09-02", "奶制品", 777, { shipCity: "邻川市" }), // 发往外地：不计入
    ]);
    await db.insert(customerMonth).values([
      { customerId: A.id, month: "2025-06", milkAmt: 300 },
      { customerId: A.id, month: "2025-07", milkAmt: 300 },
      { customerId: A.id, month: "2025-08", auxAmt: 200 },
      { customerId: A.id, month: "2025-09", milkAmt: 50, refundAmt: -20 },
    ]);
    // A、B 对上同一品牌组的两家店；A 有断档信号
    await db.insert(customerStore).values([
      { customerId: A.id, storeId: nonChain[0]!.id, verdict: "已匹配", judgedBy: "人工", judgedAt: new Date() },
      { customerId: B.id, storeId: nonChain[1]!.id, verdict: "已匹配", judgedBy: "高档自动", judgedAt: new Date() },
    ]);
    const [g] = await db.insert(brandGroup).values({ cityId: c!.id, name: "甲乙品牌" }).returning();
    await db.insert(storeBrand).values([{ storeId: nonChain[0]!.id, brandGroupId: g!.id }, { storeId: nonChain[1]!.id, brandGroupId: g!.id }]);
    await db.insert(signal).values({ customerId: A.id, month: "2025-09", kind: "断档", value: { gap: 40 }, reason: "测试" });
    await db.insert(storeTagMonth).values([
      { storeId: nonChain[0]!.id, month: "2025-09", tagKey: "coop", value: "coop_multi", source: "ledger" },
      { storeId: nonChain[0]!.id, month: "2025-09", tagKey: "vol", value: { tier: "vol_s", box: 1 }, source: "ledger" },
    ]);
    // 一条拜访：清单里有联系方式，本地门店数据页不能带出来
    const [sp] = await db.select().from(salesperson).where(eq(salesperson.name, "销售甲"));
    const [u] = await db.select().from(appUser).limit(1);
    await db.insert(checkin).values({ code: "SL-K-D000001", clientId: randomUUID(), storeId: nonChain[2]!.id, salespersonId: sp!.id, userId: u!.id,
      deviceTime: new Date(), lng: 116.7, lat: 39.6, result: "meet_yes", answers: { contact_name: "王老板", contact: "10000000001", milk: ["示例奶五"], vol: "6–10 箱", need: ["价格"] } });
  });
  afterAll(async () => { await app.close(); await pool.end(); });
  const ops = () => login(app, PHONE["测试·城市运营"]!, password);

  it("二批与内部往来：统计期内、只算收货在本城的行，三类拆分", async () => {
    const r = (await (await ops()).call("GET", "/api/ops/data/resale?city=SL")).json();
    expect(r.months).toEqual(["2025-05", "2025-06", "2025-07", "2025-08", "2025-09"]);
    expect(r.split).toEqual([
      { k: "终端", n: 2, amt: 300 + 300 + 200 + 50 - 20 + 800, share: expect.any(Number) },
      { k: "二批", n: 1, amt: 1000, share: expect.any(Number) },
      { k: "内部往来", n: 1, amt: 100, share: expect.any(Number) },
    ]);
    expect(r.termRefund).toBe(-20);
    expect(r.outAmt).toBe(777);
    expect(r.internal[0]).toMatchObject({ name: "示例展会", note: `结算方式为${OFFSET_PAY}` });
    expect(r.resaleMix[0]).toMatchObject({ k: "奶制品", share: 100, margin: 5 });
  });

  it("经营画像：终端正向供货、月均用奶分位、只买奶", async () => {
    const r = (await (await ops()).call("GET", "/api/ops/data/biz?city=SL")).json();
    expect(r.termPos).toBe(1650);
    expect(r).toMatchObject({ nCust: 2, nMilk: 2, nMilkOnly: 1, nAux: 1, warn: 1 });
    // A：6 月起 4 个月共 6 箱 → 1.5；B：8 月起 2 个月共 4 箱 → 2
    expect(r.q).toMatchObject({ p50: 1.8 });
    // 两家都对上了示例东区的门店：门店所在区优先于客户收货区（示例南区）
    expect(r.byDistrict).toEqual([{ k: "示例东区", n: 2, amt: 1650, share: 100, warn: 1, drop: 0 }]);
  });

  it("经营画像逐月状态：尚未合作、偶发、稳定，矩阵沿用统计期", async () => {
    const r = (await (await ops()).call("GET", "/api/ops/data/biz/flow?city=SL")).json();
    expect(r.months).toEqual(["2025-04", "2025-05", "2025-06", "2025-07", "2025-08", "2025-09"]);
    const by = Object.fromEntries(r.customers.map((c: { code: string }) => [c.code, c]));
    expect(Object.keys(by).sort()).toEqual(["SL-C-T1", "SL-C-T2"]); // 二批、内部往来不进
    expect(by["SL-C-T1"].states).toEqual(["偶发订货", "未订货", "偶发订货", "连续订货", "连续订货", "连续订货"]); // 5 月断一个月，6、7 月起重新连上
    expect(by["SL-C-T2"].states).toEqual(["尚未合作", "尚未合作", "尚未合作", "尚未合作", "偶发订货", "连续订货"]);
    expect(by["SL-C-T1"].amounts[5]).toBe(50); // 发往外地的 777 不计
    expect(by["SL-C-T1"]).toMatchObject({ box: 1.5, nonMilk: 23.5, milkOnly: false }); // 期内奶 650、辅料 200
    expect(by["SL-C-T2"]).toMatchObject({ box: 2, nonMilk: 0, milkOnly: true });
    expect(by["SL-C-T1"].store).toBeTruthy();
    expect(r.medBox).toBe(1.8);
  });

  it("经营画像及逐月图只给运营，销售仍可查看客户采购", async () => {
    const o = await ops(), s = await login(app, PHONE["测试·销售甲"]!, password);
    for (const endpoint of ["biz", "biz/flow"]) {
      const url = `/api/ops/data/${endpoint}?city=SL`;
      expect((await s.call("GET", url)).statusCode).toBe(403);
      expect((await o.call("GET", url)).statusCode).toBe(200);
    }
    expect((await s.call("GET", "/api/ops/data/fin?city=SL")).statusCode).toBe(200);
  });

  it("财务信息：每家的品类与逐月、品牌组折叠、断档线索、核实结果可存可清", async () => {
    const o = await ops();
    const r = (await o.call("GET", "/api/ops/data/fin?city=SL")).json();
    expect(r.rows.map((x: { name: string }) => x.name).sort()).toEqual(["乙咖啡", "甲咖啡"]);
    const a = r.rows.find((x: { name: string }) => x.name === "甲咖啡");
    expect(a).toMatchObject({ amt: 850, refund: -20, cat: [650, 0, 200, 0], days: 4, first: "2025-06-10", last: "2025-09-10", gap: 20, inBrand: true, fl: ["warn", "stable"] }); // 订货 4 天 ≥ stable_days
    expect(a.mon).toEqual([[0, 0, 0, 0], [300, 0, 0, 0], [300, 0, 0, 0], [0, 0, 200, 0], [50, 0, 0, 0]]);
    expect(a.clues.some((c: [number, string]) => c[0] < 0 && c[1].startsWith("末月供货下降"))).toBe(true);
    expect(r.rows.find((x: { name: string }) => x.name === "乙咖啡").store.auto).toBe(true);
    expect(r.brands).toEqual([{ name: "甲乙品牌", kind: "本地品牌", stores: 2, members: expect.arrayContaining(["SL-C-T1", "SL-C-T2"]) }]);
    expect((await o.call("PUT", "/api/ops/fin-notes/SL-C-T1", { note: "生意变差" })).statusCode).toBe(200);
    expect((await o.call("GET", "/api/ops/data/fin?city=SL")).json().rows.find((x: { key: string }) => x.key === "SL-C-T1").note).toBe("生意变差");
    expect((await o.call("PUT", "/api/ops/fin-notes/SL-C-T1", { note: "随便写" })).statusCode).toBe(400);
    await o.call("PUT", "/api/ops/fin-notes/SL-C-T1", { note: null });
    expect((await o.call("GET", "/api/ops/data/fin?city=SL")).json().rows.find((x: { key: string }) => x.key === "SL-C-T1").note).toBe(null);
  });

  it("标签库：账本标签 + 业态规模电话；全国连锁没合作的不列", async () => {
    const r = (await (await ops()).call("GET", "/api/ops/data/lib?city=SL")).json();
    const nonChain = S.filter((s) => s.scale !== "全国连锁");
    const a = r.stores.find((s: { code: string }) => s.code === nonChain[0]!.code);
    expect(a.tags).toEqual(expect.arrayContaining(["coop_multi", "vol_s"]));
    expect(a.brand).not.toBeNull();
    const chain = S.find((s) => s.scale === "全国连锁");
    if (chain) expect(r.stores.some((s: { code: string }) => s.code === chain.code)).toBe(false);
    expect(r.newOpenReady).toBe(false);
    // 门店电话只给打码值：任何一段都不能露出 4 位以上连续数字
    const tels = (r.stores as { tel: string | null }[]).map((s) => s.tel).filter((t): t is string => !!t);
    expect(tels.length).toBeGreaterThan(0);
    for (const t of tels) expect(t).toMatch(/^\*{4}\d{0,4}( \/ \*{4}\d{0,4})*$/);
  });

  it("本地门店数据：清单汇总不带联系方式；销售看不了", async () => {
    const r = (await (await ops()).call("GET", "/api/ops/data/local?city=SL")).json();
    expect(r.profiles).toHaveLength(1);
    expect(r.profiles[0].f).toEqual({ milk: ["示例奶五"], vol: "6–10 箱", need: ["价格"] });
    expect(r.milks).toHaveLength(6);
    const s = await login(app, PHONE["测试·销售甲"]!, password);
    expect((await s.call("GET", "/api/ops/data/local?city=SL")).statusCode).toBe(403);
    expect((await s.call("GET", "/api/milk-brands")).json()).toHaveLength(6); // 销售能读（拜访清单要用）
    expect((await s.call("POST", "/api/ops/milk-brands", { city: "SL", name: "新奶" })).statusCode).toBe(403);
  });

  it("门店详情：用奶走势、订货节奏、同品牌门店；本城销售可看品类金额", async () => {
    const nonChain = S.filter((s) => s.scale !== "全国连锁");
    const r = (await (await ops()).call("GET", `/api/stores/${nonChain[0]!.code}`)).json();
    expect(r.ledger).toMatchObject({ customers: ["甲咖啡"], months: ["2025-05", "2025-06", "2025-07", "2025-08", "2025-09"], warn: 40, days: 4, first: "2025-06-10", last: "2025-09-10" });
    expect(r.brand).toMatchObject({ name: "甲乙品牌", stores: [{ code: nonChain[1]!.code }] });
    expect(r.isOps).toBe(true);
    expect(r.plan).toBeNull();
    const sales = await login(app, PHONE["测试·销售甲"]!, password);
    const x = (await sales.call("GET", `/api/stores/${nonChain[0]!.code}`)).json();
    expect(x.ledger.mix).toEqual(r.ledger.mix);
    expect(x.ledger.mix).toEqual({ milk: 650, coffee: 0, aux: 200, other: 0 });
    expect(x.isOps).toBe(false);
  });

  it("牛奶品牌：加、重名拒绝、删非默认、默认不能删、删了能再加回来", async () => {
    const o = await ops();
    const m = (await o.call("POST", "/api/ops/milk-brands", { city: "SL", name: "新奶" })).json();
    expect((await o.call("POST", "/api/ops/milk-brands", { city: "SL", name: "新奶" })).statusCode).toBe(409);
    expect((await o.call("DELETE", `/api/ops/milk-brands/${m.id}?city=SL`)).statusCode).toBe(200);
    const def = (await o.call("GET", "/api/milk-brands")).json().find((x: { isDefault: boolean }) => x.isDefault);
    expect((await o.call("DELETE", `/api/ops/milk-brands/${def.id}?city=SL`)).statusCode).toBe(409);
    expect((await o.call("POST", "/api/ops/milk-brands", { city: "SL", name: "新奶" })).statusCode).toBe(200);
  });
  it("客户采购归类与合并：未归类合并成一张、并入已归类、再导入仍挂过去、拆开", async () => {
    const o = await ops(), s = await login(app, PHONE["测试·销售甲"]!, password);
    const [c] = await db.select().from(city).where(eq(city.code, "SL"));
    const [b] = await db.select().from(importBatch).limit(1);
    const cust = async (code: string, name: string) =>
      (await db.insert(customer).values({ code, cityId: c!.id, shipCity: "示例市", shipDistrict: "示例东区", canonicalName: name, kind: "终端" }).returning())[0]!;
    const C = await cust("SL-C-T5", "丙咖啡"), D = await cust("SL-C-T6", "丙咖啡-小王");
    await db.insert(customerAlias).values([
      { customerId: C.id, ledgerAccount: "示例", rawName: "丙咖啡", firstMonth: "2025-08" },
      { customerId: D.id, ledgerAccount: "示例", rawName: "丙咖啡-小王", firstMonth: "2025-09" },
    ]);
    const l = (cu: typeof C, date: string, amount: number) => ({ batchId: b!.id, customerId: cu.id, ledgerAccount: "示例", rawCustomerName: cu.canonicalName,
      shipCity: "示例市", date, productName: "奶制品一号", category: "奶制品", quantity: 1, unit: "箱", amount });
    await db.insert(ledgerLine).values([l(C, "2025-08-03", 120), l(D, "2025-09-03", 80)]);
    let r = (await o.call("GET", "/api/ops/data/fin?city=SL")).json();
    const row = (k: string) => r.rows.find((x: { key: string }) => x.key === k);
    expect(row("SL-C-T1")).toMatchObject({ cls: true, mergeable: true, merged: [] });
    expect(row("SL-C-T5")).toMatchObject({ cls: false, amt: 120 });
    expect(row("SL-C-T6")).toMatchObject({ cls: false, amt: 80 });

    // 销售不能合并；已归类的不能被合并走；二批不能合并
    expect((await s.call("POST", "/api/ops/customers/merge", { city: "SL", from: ["SL-C-T6"], into: "SL-C-T5" })).statusCode).toBe(403);
    expect((await o.call("POST", "/api/ops/customers/merge", { city: "SL", from: ["SL-C-T1"], into: "SL-C-T5" })).statusCode).toBe(409);
    expect((await o.call("POST", "/api/ops/customers/merge", { city: "SL", from: ["SL-C-T3"], into: "SL-C-T5" })).statusCode).toBe(409);

    // 未归类合并成一张
    expect((await o.call("POST", "/api/ops/customers/merge", { city: "SL", from: ["SL-C-T6"], into: "SL-C-T5" })).statusCode).toBe(200);
    r = (await o.call("GET", "/api/ops/data/fin?city=SL")).json();
    expect(row("SL-C-T6")).toBeUndefined();
    expect(row("SL-C-T5")).toMatchObject({ amt: 200, alias: ["丙咖啡-小王"], merged: [{ code: "SL-C-T6", name: "丙咖啡-小王" }] });
    // 再并入已归类的甲：之前并进丙的一起过去
    expect((await o.call("POST", "/api/ops/customers/merge", { city: "SL", from: ["SL-C-T5"], into: "SL-C-T1" })).statusCode).toBe(200);
    r = (await o.call("GET", "/api/ops/data/fin?city=SL")).json();
    expect(row("SL-C-T5")).toBeUndefined();
    expect(row("SL-C-T1").amt).toBe(850 + 200);
    expect(row("SL-C-T1").merged.map((m: { code: string }) => m.code).sort()).toEqual(["SL-C-T5", "SL-C-T6"]);
    expect(row("SL-C-T1").alias).toEqual(expect.arrayContaining(["丙咖啡", "丙咖啡-小王"]));
    // 已合并的不能再合并
    expect((await o.call("POST", "/api/ops/customers/merge", { city: "SL", from: ["SL-C-T6"], into: "SL-C-T2" })).statusCode).toBe(409);

    // 拆开丙：按别名把丙的账本行挂回去（丁仍在甲里）
    const m5 = row("SL-C-T1").merged.find((m: { code: string }) => m.code === "SL-C-T5");
    expect((await s.call("POST", `/api/ops/customer-merges/${m5.id}/undo`, {})).statusCode).toBe(403);
    expect((await o.call("POST", `/api/ops/customer-merges/${m5.id}/undo`, {})).statusCode).toBe(200);
    expect((await o.call("POST", `/api/ops/customer-merges/${m5.id}/undo`, {})).statusCode).toBe(409);
    r = (await o.call("GET", "/api/ops/data/fin?city=SL")).json();
    expect(row("SL-C-T5")).toMatchObject({ amt: 120, cls: false });
    expect(row("SL-C-T1").amt).toBe(850 + 80);
    const m6 = row("SL-C-T1").merged.find((m: { code: string }) => m.code === "SL-C-T6");
    await o.call("POST", `/api/ops/customer-merges/${m6.id}/undo`, {});
    r = (await o.call("GET", "/api/ops/data/fin?city=SL")).json();
    expect(row("SL-C-T1").amt).toBe(850);
    expect(row("SL-C-T6").amt).toBe(80);
  });
});
