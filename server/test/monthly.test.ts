import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { Db } from "../src/db/client.ts";
import {
  change, city, customer, customerStore, district, monthUpdate, salesperson, store, storeMonth, storePoi, storeReport,
} from "../src/db/schema/index.ts";
import type { AmapPoi } from "../src/domain/storeRules.ts";
import { compare, OFFLINE_AFTER, type OldStore } from "../src/monthly/compare.ts";
import { applyCompare, coreName, dice, judgeCustomer, loadOld, matchNewCustomers } from "../src/monthly/run.ts";
import { setAmapFetcher } from "../src/routes/monthly.ts";
import { AmapStop } from "../src/monthly/amap.ts";
import { freshDb, login, PHONE } from "./helpers.ts";

// 月度更新：比对规则、采集落库、待确认、新客户对门店、上报新店审核、撤销报关店
let db: Db, pool: { end(): Promise<void> }, password: string, app: ReturnType<typeof buildApp>, cache: string;

const poi = (id: string, name: string, lng: number, lat: number, o: Partial<AmapPoi> = {}): AmapPoi =>
  ({ id, name, typecode: "050500", location: `${lng},${lat}`, address: "某路 1 号", adcode: "999101", business: { tel: "0000-1" }, photos: [], ...o });
const old = (id: number, o: Partial<OldStore> = {}): OldStore => ({
  id, poiId: `P${id}`, name: `店${id}`, brandKey: `店${id}`, lng: 116.7, lat: 39.6 + id / 100, status: "在营", source: "amap",
  coop: false, history: false, tel: "0000-1", hours: null, address: "某路 1 号", typecode: "050500", paused: false, ...o,
});

describe("比对规则", () => {
  it("照常、信息变化、换招牌、重新出现、疑似关店、下线、疑似换 ID、新店", () => {
    const olds = [
      old(1, { name: "店1号", brandKey: "店1号" }), old(2, { tel: "0000-0" }), old(3, { name: "老招牌", brandKey: "老招牌" }), old(4, { status: "疑似关店" }),
      old(5), old(6, { status: "疑似关店", missedMonths: OFFLINE_AFTER - 1 }), old(7, { status: "疑似关店", missedMonths: OFFLINE_AFTER - 1, coop: true }),
      old(8, { name: "蓝松湖咖啡(一店)", brandKey: "蓝松湖" }), old(9, { name: "蓝松湖咖啡(二店)", brandKey: "蓝松湖", history: true, coop: true }),
      old(10, { status: "疑似关店", suspectThisMonth: true }),
      old(11, { status: "疑似关店", missedMonths: 1 }),
    ];
    const pois = [
      poi("P1", "店1号", 116.7, 39.61), poi("P2", "店2", 116.7, 39.62), poi("P3", "新招牌咖啡", 116.7, 39.63), poi("P4", "店4", 116.7, 39.64),
      poi("Q8", "蓝松湖咖啡(一店)", 116.70005, 39.68), poi("Q9", "蓝松湖咖啡(二店)", 116.7, 39.69002),
      poi("N1", "新开咖啡", 116.9, 39.9), poi("N2", "店1号咖啡", 116.70001, 39.61), // N2：附近有同品牌旧店，不算新店
      poi("T1", "某五金店", 116.8, 39.8, { typecode: "060000" }), // 不在三类业态
    ];
    const ch = compare(olds, pois, new Set());
    const k = (id: number) => ch.find((c) => "storeId" in c && c.storeId === id)?.kind;
    expect([k(1), k(2), k(3), k(4), k(5), k(6), k(7)]).toEqual(["照常", "信息变化", "换招牌", "重新出现", "疑似关店", "下线", "下线"]);
    expect(k(11)).toBe(1 + 1 < OFFLINE_AFTER ? "疑似关店" : "下线");
    expect(ch.find((c) => c.kind === "下线" && c.storeId === 7)).toMatchObject({ confirm: true }); // 已合作的进待确认
    expect(ch.find((c) => c.kind === "疑似换ID" && c.storeId === 8)).toMatchObject({ confirm: false }); // 没历史的自动合并
    expect(ch.find((c) => c.kind === "疑似换ID" && c.storeId === 9)).toMatchObject({ confirm: true });
    expect(k(10)).toBeUndefined(); // 同月重跑不升级
    expect(ch.filter((c) => c.kind === "新店").map((c) => c.kind === "新店" && c.poi.id)).toEqual(["N1"]);
    // 没采完：不判搜不到
    expect(compare(olds, pois, new Set(), false).some((c) => c.kind === "疑似关店" || c.kind === "下线")).toBe(false);
  });
});

describe("新客户自动匹配规则", () => {
  const lib = [
    { id: 1, code: "S1", name: "青禾咖啡(河边店)", address: "", bk: "青禾", district: "示例南区" },
    { id: 2, code: "S2", name: "LIUYE柳叶咖啡(一号店)", address: "", bk: "liuye柳叶", district: "示例东区" },
    { id: 3, code: "S3", name: "麦田烘焙(商场店)", address: "", bk: "麦田烘焙", district: "示例新区" },
    { id: 4, code: "S4", name: "麦田烘焙(街边店)", address: "", bk: "麦田烘焙", district: "示例新区" },
  ];
  const ds = new Set(["示例南区", "示例东区", "示例新区", "示例北区"]);
  it("店名一致且区县只有一家自动通过；同名多家、区县不对、认不出的人工", () => {
    expect(judgeCustomer({ canonicalName: "青禾咖啡", shipDistrict: "示例南区" }, lib, ds)).toMatchObject({ auto: "位置", store: { code: "S1" } });
    expect(judgeCustomer({ canonicalName: "青禾咖啡", shipDistrict: "示例北区" }, lib, ds)).toMatchObject({ auto: null, why: "示例北区没有店名相近的门店" });
    expect(judgeCustomer({ canonicalName: "麦田烘焙", shipDistrict: "示例新区" }, lib, ds)).toMatchObject({ auto: null, cands: [{ code: "S3" }, { code: "S4" }] });
    expect(judgeCustomer({ canonicalName: "青禾咖啡", shipDistrict: "新河区" }, lib, ds)).toMatchObject({ auto: null });
    expect(judgeCustomer({ canonicalName: "王", shipDistrict: null }, lib, ds)).toMatchObject({ auto: null });
  });
  it("相似度够高且区县只有一家算模糊匹配", () => {
    expect(coreName("柳叶咖啡店")).toBe("柳叶");
    expect(dice("liuye柳叶", "柳叶")).toBeLessThan(1);
    const j = judgeCustomer({ canonicalName: "LIUYE柳叶", shipDistrict: "示例东区" }, lib, ds);
    expect(j.auto).toBe("位置"); // 品牌键一致
    const f = judgeCustomer({ canonicalName: "青禾咖啡馆", shipDistrict: "示例南区" }, lib, ds);
    expect(f).toMatchObject({ store: { code: "S1" } });
    expect(f.auto === "位置" || f.auto === "模糊").toBe(true);
  });
});

describe("月度更新接口", () => {
  let S: { id: number; code: string; name: string; lng: number; lat: number; poi: string }[];
  beforeAll(async () => {
    ({ db, pool, password } = await freshDb());
    app = buildApp(db);
    cache = mkdtempSync(`${tmpdir()}/fieldops-amap-`);
    S = (await db.select({ id: store.id, code: store.code, name: store.name, lng: store.lng, lat: store.lat, poi: storePoi.poiId }).from(store)
      .innerJoin(storePoi, and(eq(storePoi.storeId, store.id), isNull(storePoi.validTo))).innerJoin(district, eq(district.id, store.districtId))
      .where(eq(district.adcode, "999101")).limit(3));
    // 假高德：每个区县、每一轮都只返回这几家（第 1 页不满 25 条，不翻页、不细分）
    const pois = [
      poi(S[0]!.poi, S[0]!.name, S[0]!.lng, S[0]!.lat, { business: { tel: "0000-99999999" } }),
      poi(S[1]!.poi, S[1]!.name, S[1]!.lng, S[1]!.lat),
      poi("NEW-POI-1", "测试新开咖啡馆", 116.71, 39.58),
    ];
    setAmapFetcher(async (p) => ({ status: "1", pois: p.page_num === "1" ? pois : [] }), cache);
  });
  afterAll(async () => { setAmapFetcher(undefined); rmSync(cache, { recursive: true, force: true }); await app.close(); await pool.end(); });
  const ops = () => login(app, PHONE["测试·城市运营"]!, password);

  it("采集比对：信息变化、新店入库、搜不到的标疑似关店；同月重跑走缓存、不升级成下线", async () => {
    const o = await ops();
    const r = await o.call("POST", "/api/ops/month-update/collect", { city: "SL", wait: true, budget: 500 });
    expect(r.statusCode).toBe(200);
    expect(r.json().steps.collect).toMatchObject({ status: "已完成" });
    expect(r.json().steps.compare.counts).toMatchObject({ 新店: 1 });
    expect(r.json().steps.compare.counts.信息变化).toBeGreaterThanOrEqual(1); // 测试 POI 的电话、地址和库里不同
    const g = (await o.call("GET", "/api/ops/month-update?city=SL")).json();
    expect(g.counts.疑似关店.n).toBeGreaterThan(100);
    const [n] = await db.select().from(store).where(eq(store.name, "测试新开咖啡馆"));
    expect(n).toMatchObject({ status: "在营", bizType: "coffee" });
    const [m] = await db.select().from(storeMonth).where(eq(storeMonth.storeId, S[0]!.id)).orderBy(storeMonth.month);
    expect(m).toBeTruthy();
    const [s2] = await db.select().from(store).where(eq(store.id, S[2]!.id));
    expect(s2!.status).toBe("疑似关店");
    // 重跑：全部走缓存，搜不到的仍是疑似关店
    const r2 = (await o.call("POST", "/api/ops/month-update/collect", { city: "SL", wait: true })).json();
    expect(r2.steps.collect).toMatchObject({ status: "已完成", calls: 0 });
    expect((await db.select().from(store).where(eq(store.id, S[2]!.id)))[0]!.status).toBe("疑似关店");
    // 销售看不了
    const s = await login(app, PHONE["测试·销售甲"]!, password);
    expect((await s.call("GET", "/api/ops/month-update?city=SL")).statusCode).toBe(403);
  });

  it("旧的待确认（下线）仍能确认、撤销；新客户自动匹配与人工处理", async () => {
    const o = await ops();
    const [mu] = await db.select().from(monthUpdate);
    const [ch] = await db.insert(change).values({ monthUpdateId: mu!.id, kind: "下线", storeId: S[2]!.id, confirmStatus: "待确认" }).returning();
    expect((await o.call("GET", "/api/ops/badges?city=SL")).json().update).toBe(1); // 导航角标
    expect((await o.call("POST", `/api/ops/changes/${ch!.id}/confirm`, {})).statusCode).toBe(200);
    expect((await o.call("GET", "/api/ops/badges?city=SL")).json().update).toBe(0);
    expect((await db.select().from(store).where(eq(store.id, S[2]!.id)))[0]!).toMatchObject({ status: "下线", offlineReason: "连续搜不到" });
    expect((await o.call("POST", `/api/ops/changes/${ch!.id}/confirm`, {})).statusCode).toBe(409);
    await o.call("POST", `/api/ops/changes/${ch!.id}/undo`, {});
    expect((await db.select().from(store).where(eq(store.id, S[2]!.id)))[0]!.status).toBe("在营");

    const [cy] = await db.select().from(city).where(eq(city.code, "SL"));
    // 店名一致、全城只有一家的自动通过；对不上的进人工处理
    await db.insert(customer).values([
      { code: "SL-C-T1", cityId: cy!.id, shipCity: "示例市", canonicalName: "测试新开咖啡馆", kind: "终端" },
      { code: "SL-C-T2", cityId: cy!.id, shipCity: "示例市", shipDistrict: "示例东区", canonicalName: "飞鸟工作室", kind: "终端" },
      { code: "SL-C-T3", cityId: cy!.id, shipCity: "示例市", canonicalName: "鹭鸶小屋", kind: "终端" },
    ]);
    expect(await matchNewCustomers(db, mu!.id, cy!.id)).toEqual({ 位置: 1, 模糊: 0, manual: 2 });
    const [fresh] = await db.select().from(store).where(eq(store.name, "测试新开咖啡馆"));
    const autoLink = await db.select().from(customerStore).where(and(eq(customerStore.storeId, fresh!.id), isNull(customerStore.validTo)));
    expect(autoLink[0]).toMatchObject({ verdict: "已匹配", judgedBy: "高档自动", matchTier: "高" });
    let g = (await o.call("GET", "/api/ops/month-update?city=SL")).json();
    const auto = g.done.find((x: { customer: string }) => x.customer === "测试新开咖啡馆");
    expect(auto.after).toMatchObject({ auto: "位置", store: { code: fresh!.code } });
    const t2 = g.pending.find((x: { customer: string }) => x.customer === "飞鸟工作室");
    const t3 = g.pending.find((x: { customer: string }) => x.customer === "鹭鸶小屋");
    expect(t2.after.why).toBe("示例东区没有店名相近的门店");
    expect(t2.customerDistrict).toBe("示例东区");

    // 撤销自动通过：回到人工处理，重跑也不再自动
    expect((await o.call("POST", `/api/ops/changes/${auto.id}/undo`, {})).statusCode).toBe(200);
    expect((await db.select().from(customerStore).where(and(eq(customerStore.storeId, fresh!.id), isNull(customerStore.validTo)))).length).toBe(0);
    expect(await matchNewCustomers(db, mu!.id, cy!.id)).toMatchObject({ 位置: 0, manual: 3 });
    g = (await o.call("GET", "/api/ops/month-update?city=SL")).json();
    const back = g.pending.find((x: { id: number }) => x.id === auto.id);
    expect(back.after).toMatchObject({ noAuto: true, why: "运营撤销了自动匹配" });
    expect(back.after.candidates.map((c: { code: string }) => c.code)).toContain(fresh!.code);
    // 人工从候选里选回来
    expect((await o.call("POST", `/api/ops/changes/${auto.id}/confirm`, {})).statusCode).toBe(409); // 没选门店
    expect((await o.call("POST", `/api/ops/changes/${auto.id}/confirm`, { store: fresh!.code })).statusCode).toBe(200);

    // 服务器没配 Key：不重试空等，原因直接报给页面
    setAmapFetcher(async () => { throw new AmapStop("服务器上没有配高德 Key（AMAP_WEB_KEY）"); }, cache);
    const t0 = Date.now(), nk = await o.call("POST", `/api/ops/changes/${t2.id}/amap`, { keyword: "没有Key" });
    expect(nk.statusCode).toBe(502);
    expect(nk.json().message).toContain("没有配高德 Key");
    expect(Date.now() - t0).toBeLessThan(1500);

    // 人工处理 ①：高德搜索，库里没有就入门店库并通过
    setAmapFetcher(async (p) => p._api === "text"
      ? { status: "1", pois: [poi("AMAP-T2", "飞鸟工作室(城东店)", 116.712, 39.581, { adcode: "999101", adname: "示例东区" })] }
      : { status: "1", pois: [] }, cache);
    const calls0 = (await db.select().from(monthUpdate))[0]!.amapCalls;
    const sr = await o.call("POST", `/api/ops/changes/${t2.id}/amap`, { keyword: "飞鸟" });
    expect(sr.statusCode).toBe(200);
    expect(sr.json().pois).toEqual([expect.objectContaining({ id: "AMAP-T2", name: "飞鸟工作室(城东店)", store: null })]);
    expect((await db.select().from(monthUpdate))[0]!.amapCalls).toBe(calls0 + 1);
    expect((await o.call("POST", `/api/ops/changes/${t2.id}/amap`, { keyword: "飞鸟" })).json().calls).toBe(0); // 同关键字走缓存
    expect((await o.call("POST", `/api/ops/changes/${t2.id}/amap-confirm`, { keyword: "别的词", poi: "AMAP-T2" })).statusCode).toBe(409);
    expect((await o.call("POST", `/api/ops/changes/${t2.id}/amap-confirm`, { keyword: "飞鸟", poi: "AMAP-T2" })).statusCode).toBe(200);
    const [made] = await db.select().from(store).where(eq(store.name, "飞鸟工作室(城东店)"));
    expect(made).toMatchObject({ status: "在营", source: "amap" });
    const [t2c] = await db.select().from(change).where(eq(change.id, t2.id));
    expect(t2c).toMatchObject({ confirmStatus: "已确认" });
    expect(t2c!.after).toMatchObject({ via: "高德", created: true });
    expect((await db.select().from(customerStore).where(and(eq(customerStore.storeId, made!.id), isNull(customerStore.validTo)))).length).toBe(1);
    // 撤销：回到人工处理，门店留在库里
    await o.call("POST", `/api/ops/changes/${t2.id}/undo`, {});
    expect((await db.select().from(change).where(eq(change.id, t2.id)))[0]!.confirmStatus).toBe("待确认");
    expect((await db.select().from(store).where(eq(store.id, made!.id)))[0]!.status).toBe("在营");

    // 人工处理 ②：放入未归类，判“找不到”，可撤销
    expect((await o.call("POST", `/api/ops/changes/${t3.id}/unclassify`, {})).statusCode).toBe(200);
    expect((await o.call("POST", `/api/ops/changes/${t3.id}/unclassify`, {})).statusCode).toBe(409);
    const [t3l] = await db.select().from(customerStore).innerJoin(customer, eq(customer.id, customerStore.customerId))
      .where(and(eq(customer.code, "SL-C-T3"), isNull(customerStore.validTo)));
    expect(t3l!.customer_store).toMatchObject({ verdict: "找不到", storeId: null, judgedBy: "人工" });
    expect(await matchNewCustomers(db, mu!.id, cy!.id)).toMatchObject({ manual: 1 }); // 放入未归类的不再重复提
    await o.call("POST", `/api/ops/changes/${t3.id}/undo`, {});
    expect((await db.select().from(change).where(eq(change.id, t3.id)))[0]!.confirmStatus).toBe("待确认");
    // 销售不能处理
    const s = await login(app, PHONE["测试·销售甲"]!, password);
    expect((await s.call("POST", `/api/ops/changes/${t3.id}/unclassify`, {})).statusCode).toBe(403);
  });

  it("收货在外地的客户：在收货城市里搜，入库标外地，不上门店列表、不进月度比对", async () => {
    const o = await ops();
    const [mu] = await db.select().from(monthUpdate);
    const [cy] = await db.select().from(city).where(eq(city.code, "SL"));
    await db.insert(customer).values({ code: "SL-C-T9", cityId: cy!.id, shipCity: "邻川市", shipDistrict: "新河区", canonicalName: "合成小馆", kind: "终端" });
    await matchNewCustomers(db, mu!.id, cy!.id);
    const g = (await o.call("GET", "/api/ops/month-update?city=SL")).json();
    const t9 = g.pending.find((x: { customer: string }) => x.customer === "合成小馆");
    expect(t9).toMatchObject({ customerCity: "邻川市", customerDistrict: "新河区" });
    const seen: Record<string, string>[] = [];
    setAmapFetcher(async (p) => { seen.push(p); return { status: "1", pois: [
      poi("AMAP-IN", "合成面馆", 116.47, 39.56, { adcode: "999106", adname: "示例东县", cityname: "示例市" }),
      poi("AMAP-OUT", "合成小馆", 115.94, 39.25, { adcode: "999801", adname: "新河区", cityname: "邻川市" }),
    ] }; }, cache);
    const sr = (await o.call("POST", `/api/ops/changes/${t9.id}/amap`, { keyword: "合成小馆" })).json();
    expect(seen[0]).toMatchObject({ region: "邻川市", city_limit: "true" });
    expect(sr.pois.map((x: { id: string; outside: string | null }) => [x.id, x.outside])).toEqual([["AMAP-OUT", "邻川市"], ["AMAP-IN", null]]); // 同区县排前
    expect(sr.region).toBe("邻川市新河区"); // 预填：收货城市 + 区县
    // 运营改区域：本城区县换成 adcode；外地“城市 + 区县”按城市搜
    await o.call("POST", `/api/ops/changes/${t9.id}/amap`, { keyword: "合成", region: "示例市示例东区" });
    expect(seen.at(-1)).toMatchObject({ region: "999101", keywords: "合成" });
    await o.call("POST", `/api/ops/changes/${t9.id}/amap`, { keyword: "合成", region: "示范州样本市" });
    expect(seen.at(-1)).toMatchObject({ region: "示范州" });
    await o.call("POST", `/api/ops/changes/${t9.id}/amap`, { keyword: "合成", region: "示范县" });
    expect(seen.at(-1)).toMatchObject({ region: "示范县" });
    expect((await o.call("POST", `/api/ops/changes/${t9.id}/amap-confirm`, { keyword: "合成小馆", poi: "AMAP-OUT" })).statusCode).toBe(200);
    const [made] = await db.select().from(store).where(eq(store.name, "合成小馆"));
    expect(made).toMatchObject({ outsideCity: "邻川市", districtId: null, status: "在营" });
    expect((await db.select().from(change).where(eq(change.id, t9.id)))[0]!.after).toMatchObject({ via: "高德", outsideCity: "邻川市" });
    const list = (await o.call("GET", "/api/stores?city=SL")).json() as { code: string }[];
    expect(list.some((x) => x.code === made!.code)).toBe(false);
    expect((await loadOld(db, cy!.id)).some((x) => x.id === made!.id)).toBe(false);
    expect((await o.call("GET", `/api/stores/${made!.code}`)).json().outsideCity).toBe("邻川市");
    await db.insert(customer).values({ code: "SL-C-T8", cityId: cy!.id, shipCity: "邻川市", canonicalName: "不存在的店", kind: "终端" });
    await matchNewCustomers(db, mu!.id, cy!.id);
    const t8 = (await o.call("GET", "/api/ops/month-update?city=SL")).json().pending.find((x: { customer: string }) => x.customer === "不存在的店");
    // 高德找不到时回的占位结果（没有 POI ID）不算搜到
    setAmapFetcher(async () => ({ status: "1", pois: [{ name: "示范省邻川市新河区不存在的店", address: "不存在的店", adcode: "999801", location: "115.9,39.2" } as unknown as AmapPoi] }), cache);
    expect((await o.call("POST", `/api/ops/changes/${t8.id}/amap`, { keyword: "不存在的店" })).json().pois).toEqual([]);
  });

  it("上报新店审核、撤销报关店", async () => {
    const o = await ops();
    const [sp] = await db.select().from(salesperson).where(eq(salesperson.name, "销售甲"));
    await db.update(store).set({ status: "待审核", source: "sales_report" }).where(eq(store.id, S[0]!.id));
    await db.insert(storeReport).values({ code: "SL-R-T1", storeId: S[0]!.id, reporterSpId: sp!.id });
    const g = (await o.call("GET", "/api/ops/month-update?city=SL")).json();
    expect(g.reports.map((x: { code: string }) => x.code)).toEqual(["SL-R-T1"]);
    expect((await o.call("POST", "/api/ops/store-reports/SL-R-T1/approve", {})).statusCode).toBe(200);
    expect((await db.select().from(store).where(eq(store.id, S[0]!.id)))[0]!.status).toBe("在营");
    expect((await o.call("POST", "/api/ops/store-reports/SL-R-T1/reject", {})).statusCode).toBe(409);

    await db.update(store).set({ status: "下线", offlineReason: "销售报关店", offlineAt: new Date() }).where(eq(store.id, S[1]!.id));
    expect((await o.call("GET", "/api/ops/month-update?city=SL")).json().closed.map((x: { code: string }) => x.code)).toContain(S[1]!.code);
    expect((await o.call("POST", `/api/ops/stores/${S[1]!.code}/reopen`, {})).statusCode).toBe(200);
    expect((await db.select().from(store).where(eq(store.id, S[1]!.id)))[0]!.status).toBe("在营");
  });
});

describe("门店下线累计次数", () => {
  let db2: Db, pool2: { end(): Promise<void> };
  beforeAll(async () => { ({ db: db2, pool: pool2 } = await freshDb()); });
  afterAll(async () => { await pool2.end(); });

  it("连续搜不到满 OFFLINE_AFTER 个月才下线，同月重跑不多计，中途重新出现后次数重算", async () => {
    const [cy] = await db2.select().from(city).where(eq(city.code, "SL"));
    const picked = await db2.select({ id: store.id, name: store.name, lng: store.lng, lat: store.lat, poi: storePoi.poiId })
      .from(store)
      .innerJoin(storePoi, and(eq(storePoi.storeId, store.id), isNull(storePoi.validTo)))
      .where(and(eq(store.cityId, cy!.id), eq(store.status, "在营"), isNull(store.outsideCity)))
      .limit(2);
    const [a, b] = picked as [typeof picked[number], typeof picked[number]];
    const ym = (i: number) => `${2090 + Math.floor((i - 1) / 12)}-${String(((i - 1) % 12) + 1).padStart(2, "0")}`;
    const mkMu = async (m: string) => (await db2.insert(monthUpdate).values({ cityId: cy!.id, month: m }).returning())[0]!;
    const statusOf = async (id: number) => (await db2.select({ status: store.status }).from(store).where(eq(store.id, id)))[0]!.status;

    for (let k = 1; k < OFFLINE_AFTER; k++) {
      const m = ym(k);
      const mu = await mkMu(m);
      await applyCompare(db2, mu.id, cy!.id, m, [], new Set(), true);
      expect(await statusOf(a.id)).toBe("疑似关店");
      expect(await statusOf(b.id)).toBe("疑似关店");
      // 同月重跑不多计、不提前下线
      await applyCompare(db2, mu.id, cy!.id, m, [], new Set(), true);
      expect(await statusOf(a.id)).toBe("疑似关店");
      expect(await statusOf(b.id)).toBe("疑似关店");
    }

    // 第 OFFLINE_AFTER 个月：a 仍搜不到 → 下线；b 重新出现 → 恢复在营
    const mHit = ym(OFFLINE_AFTER);
    const muHit = await mkMu(mHit);
    await applyCompare(db2, muHit.id, cy!.id, mHit, [poi(b.poi, b.name, b.lng, b.lat)], new Set(), true);
    expect(await statusOf(a.id)).toBe("下线");
    expect(await statusOf(b.id)).toBe("在营");

    // b 重新出现后再连续搜不到：重新从头累计，满 OFFLINE_AFTER 个月才下线
    for (let k = 1; k < OFFLINE_AFTER; k++) {
      const m = ym(OFFLINE_AFTER + k);
      const mu = await mkMu(m);
      await applyCompare(db2, mu.id, cy!.id, m, [], new Set(), true);
      expect(await statusOf(b.id)).toBe("疑似关店");
    }
    const mEnd = ym(OFFLINE_AFTER * 2);
    const muEnd = await mkMu(mEnd);
    await applyCompare(db2, muEnd.id, cy!.id, mEnd, [], new Set(), true);
    expect(await statusOf(b.id)).toBe("下线");
  });
});
