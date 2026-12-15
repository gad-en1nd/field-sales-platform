import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { Db } from "../src/db/client.ts";
import {
  appUser, brandGroup, checkin, city, customer, customerStore, district, districtOwner, ledgerPeriod, plan, planItem, quota, salesperson, signal, skip, store,
  storeBrand, storeMonth, storeTagMonth,
} from "../src/db/schema/index.ts";
import { assignDays, candidates, ensurePlan, opsSignals } from "../src/domain/plan.ts";
import { routeOrder } from "../src/routes/plan.ts";
import { mondayAt, ymd } from "../src/domain/week.ts";
import { freshDb, login, PHONE } from "./helpers.ts";

// 本周计划。引擎按固定的“此刻”测，接口按真实的本周测
let db: Db, pool: { end(): Promise<void> }, password: string, app: ReturnType<typeof buildApp>;
let cityId: number, rep: typeof salesperson.$inferSelect, direct: typeof salesperson.$inferSelect;
let S: (typeof store.$inferSelect)[];
const T = (s: string) => new Date(`${s}+08:00`);

beforeAll(async () => {
  ({ db, pool, password } = await freshDb());
  app = buildApp(db);
  [{ id: cityId }] = await db.select({ id: city.id }).from(city).where(eq(city.code, "SL")) as [{ id: number }];
  [rep] = await db.select().from(salesperson).where(eq(salesperson.name, "销售甲")) as [typeof salesperson.$inferSelect];
  [direct] = await db.select().from(salesperson).where(eq(salesperson.name, "总部直管")) as [typeof salesperson.$inferSelect];
  // 销售甲片区里的 16 家在营非连锁店：A–F 用来挂信号和标签，其余 10 家是未合作咖啡店（⑤ 候选）
  S = (await db.select({ s: store }).from(store).innerJoin(district, eq(district.id, store.districtId))
    .where(and(inArray(district.name, ["示例东区", "示例南区"]), eq(store.status, "在营"), eq(store.bizType, "coffee"))).limit(120))
    .map((x) => x.s).filter((s) => s.scale === "单店").slice(0, 16);
  const [A, B, C, D, E, F] = S;
  await db.insert(ledgerPeriod).values({ cityId, periodEnd: "2025-09-30" });
  const cust = async (name: string) => (await db.insert(customer).values({ code: `SL-C-T${name}`, cityId, shipCity: "示例市", canonicalName: name, kind: "终端" }).returning())[0]!;
  const c1 = await cust("刚断档"), c2 = await cust("下滑"), c3 = await cust("增强"), c4 = await cust("个人客户"), c5 = await cust("老客"), c6 = await cust("久断档");
  const link = (c: number, s: number | null, verdict = "已匹配") => db.insert(customerStore).values({ customerId: c, storeId: s, verdict, judgedBy: "人工", judgedAt: new Date() });
  await link(c1.id, A!.id); await link(c2.id, B!.id); await link(c3.id, C!.id); await link(c4.id, null, "个人"); await link(c5.id, E!.id); await link(c6.id, D!.id);
  const sig = (c: number, kind: string, reason: string, value: object = {}) => db.insert(signal).values({ customerId: c, month: "2025-09", kind, reason, value });
  await sig(c1.id, "断档", "断档 12 天", { gap: 12 }); await sig(c2.id, "用量下滑", "用量下滑"); await sig(c3.id, "增强", "用奶偏少");
  await sig(c4.id, "断档", "断档 20 天", { gap: 20 }); await sig(c5.id, "断档", "断档 90 天", { gap: 90 }); await sig(c6.id, "断档", "断档 45 天", { gap: 45 });
  const tag = (s: number, v: string) => db.insert(storeTagMonth).values({ storeId: s, month: "2025-09", tagKey: "coop", value: v, source: "ledger" });
  await tag(A!.id, "coop_milk_only"); await tag(B!.id, "coop_milk_only"); await tag(C!.id, "coop_milk_only"); await tag(D!.id, "coop_milk_only");
  await tag(E!.id, "past_coop"); await tag(F!.id, "coop_brand");
  const [g] = await db.insert(brandGroup).values({ cityId, name: "测试品牌" }).returning();
  await db.insert(storeBrand).values([{ storeId: A!.id, brandGroupId: g!.id }, { storeId: F!.id, brandGroupId: g!.id }]);
  // ⑤：其余 10 家有电话，前两家信息完整
  await db.insert(storeMonth).values(S.slice(6).map((s, i) => ({ storeId: s.id, month: "2025-11", name: s.name, tel: "0000-1234567",
    photoCount: i < 2 ? 5 - i : 0, hours: i < 2 ? "09:00-21:00" : null, collectedOn: "2025-11-02" })));
});
afterAll(async () => { await app.close(); await pool.end(); });

describe("排计划引擎", () => {
  it("分天：按名额依次填满，超出的落在最后一个有名额的日子；固定的卡占那天的名额", () => {
    expect(assignDays(Array(8).fill({}), [3, 3, 0, 0, 1, 0, 0])).toEqual([0, 0, 0, 1, 1, 1, 4, 4]);
    expect(assignDays([{}, { day: 0, fixed: true }, {}, {}], [2, 2, 2, 0, 0, 0, 0])).toEqual([0, 0, 1, 1]);
    expect(assignDays([{}, {}, {}], [3, 3, 3, 0, 0, 0, 0], 2)).toEqual([2, 2, 2]);
  });

  it("泳道：① 按刚断档 → 下滑 → 久断档；曾经合作和没门店的不进；② ③ 跟上；⑤ 补到名额，信息完整的排前", async () => {
    const { items } = await candidates(db, cityId, rep.id, "2025-11-17", T("2025-11-17T09:00:00"), 6);
    const [A, B, C, D, , F] = S;
    expect(items.slice(0, 5).map((x) => [x.storeId, x.lane])).toEqual([[A!.id, "1"], [B!.id, "1"], [D!.id, "1"], [C!.id, "2"], [F!.id, "3"]]);
    expect(items[4]!.reason).toContain(A!.name);
    expect(items).toHaveLength(6); // ① ② ③ 不截断，⑤ 补到 6
    expect(items[5]).toMatchObject({ storeId: S[6]!.id, lane: "5" });
    const os = await opsSignals(db, cityId);
    expect(os.map((x) => x.customer).sort()).toEqual(["个人客户", "老客"]);
    expect((await candidates(db, cityId, direct.id, "2025-11-17", T("2025-11-17T09:00:00"), 30)).items.some((x) => x.storeId === A!.id)).toBe(false);
  });

  // 固定日期放在种子数据（片区生效日）之后、离真实日期足够远的过去：写成真实的本周会和下面按“此刻”测的接口撞车
  it("懒生命周期：没到生成日没有下周草稿；到了就生成草稿；周一发布；结算上周没跑的 ① 进本周、⑤ 回候选池", async () => {
    expect(await db.transaction((t) => ensurePlan(t as unknown as Db, cityId, rep.id, "2025-11-10", T("2025-11-05T23:59:59")))).toBeNull();
    const d = await db.transaction((t) => ensurePlan(t as unknown as Db, cityId, rep.id, "2025-11-10", T("2025-11-06T00:00:00")));
    expect(d).toMatchObject({ status: "草稿" });
    const its = await db.select().from(planItem).where(eq(planItem.planId, d!.id));
    expect(its.length).toBe(20); // 默认名额 4×5
    expect(its.filter((x) => x.weekday === 1).map((x) => x.lane)).toEqual(["1", "1", "1", "2"]);
    // 周一跑了 A；其余没跑
    const [u] = await db.select().from(appUser).limit(1);
    await db.insert(checkin).values({ code: "SL-K-P000001", clientId: randomUUID(), storeId: S[0]!.id, salespersonId: rep.id, userId: u!.id,
      deviceTime: T("2025-11-10T10:00:00"), lng: 116.7, lat: 39.6, inPlan: true, answers: {} });
    const p2 = await db.transaction((t) => ensurePlan(t as unknown as Db, cityId, rep.id, "2025-11-17", T("2025-11-17T08:00:00")));
    expect(p2!.status).toBe("已发布");
    const [p1] = await db.select().from(plan).where(eq(plan.id, d!.id));
    expect(p1!.status).toBe("已发布"); // 那一周没人读过，结算时补成已发布
    const old = await db.select().from(planItem).where(eq(planItem.planId, d!.id));
    expect(old.find((x) => x.storeId === S[0]!.id)!.status).toBe("已打卡");
    expect(old.filter((x) => x.status === "未完成" && x.settleResult === "进下周").map((x) => x.lane).sort()).toEqual(["1", "1", "2"]);
    expect(old.filter((x) => x.settleResult === "回候选池").length).toBe(16);
    const now = await db.select().from(planItem).where(eq(planItem.planId, p2!.id));
    const carried = now.filter((x) => x.carriedFromItemId);
    expect(carried.length).toBe(3);
    expect(carried.every((x) => x.reason?.startsWith("上周没跑"))).toBe(true);
    // 再读一次不重复结算
    await db.transaction((t) => ensurePlan(t as unknown as Db, cityId, rep.id, "2025-11-17", T("2025-11-17T09:00:00")));
    expect((await db.select().from(planItem).where(eq(planItem.planId, p2!.id))).length).toBe(now.length);
  });

  it("顺路：最近邻 + 2-opt 连成一条不绕回的线", () => {
    const pts = [0, 3, 1, 4, 2].map((i) => ({ lng: 116.7 + i * 0.01, lat: 39.6 }));
    const o = routeOrder(pts).map((i) => pts[i]!.lng), up = [...o].sort((a, b) => a - b);
    expect([up, [...up].reverse()]).toContainEqual(o);
  });
});

describe("本周计划接口", () => {
  const W = "cur";
  const body = (x: object = {}) => ({ city: "SL", sp: "SL-P-001", week: W, ...x });
  beforeAll(async () => {
    // 本周名额每天 3 家，结果不随今天星期几变
    await db.insert(quota).values({ salespersonId: rep.id, weekMonday: ymd(mondayAt(new Date())), d1: 3, d2: 3, d3: 3, d4: 3, d5: 3, d6: 3, d7: 3 });
  });

  it("读：自动生成本周计划；名额、卡、只给运营看的信号；销售看不了", async () => {
    const ops = await login(app, PHONE["测试·城市运营"]!, password);
    const r = await ops.call("GET", "/api/ops/plan?city=SL&sp=SL-P-001");
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.plan.status).toBe("已发布");
    const today = b.week.today;
    expect(b.quota).toEqual([3, 3, 3, 3, 3, 3, 3]);
    expect(b.plan.items.length).toBe(Math.max(5, 3 * (7 - today))); // ① ② ③ 共 5 张不截断，⑤ 补到剩余名额（导入的高德快照自带电话，候选够用）
    expect(b.plan.items[0]).toMatchObject({ lane: "1", disp: today });
    expect(b.people.find((p: { code: string }) => p.code === "SL-P-001").n).toBe(b.plan.items.length);
    expect(b.opsSignals.length).toBe(2);
    const s = await login(app, PHONE["测试·销售甲"]!, password);
    expect((await s.call("GET", "/api/ops/plan?city=SL")).statusCode).toBe(403);
  });

  it("名额 ± 、跳过与撤销、挪卡、手动加店（满了先问挤谁）、顺路与恢复", async () => {
    const ops = await login(app, PHONE["测试·城市运营"]!, password);
    const get = async () => (await ops.call("GET", "/api/ops/plan?city=SL&sp=SL-P-001")).json();
    let b = await get();
    const today: number = b.week.today, n0 = b.plan.items.length;
    // 今天 +1：补一张到今天
    let r = await ops.call("POST", "/api/ops/plan/quota", body({ day: today, delta: 1 }));
    expect(r.statusCode).toBe(200);
    b = await get();
    expect(b.quota[today]).toBe(4);
    const added = r.json().added[0];
    if (added) expect(b.plan.items.find((x: { id: number }) => x.id === added.id).disp).toBe(today);
    // 今天 −1 两次：第二次今天超名额，挤掉今天最后一张非 ①
    await ops.call("POST", "/api/ops/plan/quota", body({ day: today, delta: -1 }));
    r = await ops.call("POST", "/api/ops/plan/quota", body({ day: today, delta: -1 }));
    expect(r.json().quota[today]).toBe(2);
    const before = b.plan.items.filter((x: { disp: number }) => x.disp === today).length;
    b = await get();
    if (before > 3) expect(r.json().removed.length + r.json().over.length).toBeGreaterThan(0);
    for (const x of r.json().removed) expect(x.lane).not.toBe("1");
    if (today > 0) expect((await ops.call("POST", "/api/ops/plan/quota", body({ day: today - 1, delta: 1 }))).statusCode).toBe(409);
    // 整周一次改：今天起每天 5 家，一次补多张
    const q = b.quota.map((v: number, d: number) => (d < today ? v : 5));
    r = await ops.call("POST", "/api/ops/plan/quota", body({ quota: q }));
    expect(r.statusCode).toBe(200);
    expect(r.json().quota).toEqual(q);
    b = await get();
    expect(b.quota).toEqual(q);
    for (let d = today; d < 7; d++) expect(b.plan.items.filter((x: { disp: number }) => x.disp === d).length).toBeLessThanOrEqual(Math.max(5, d === today ? 99 : 5));
    // 再改回每天 2 家：多出的卡回候选池（① 不挤）
    r = await ops.call("POST", "/api/ops/plan/quota", body({ quota: b.quota.map((v: number, d: number) => (d < today ? v : 2)) }));
    for (const x of r.json().removed) expect(x.lane).not.toBe("1");
    b = await get();

    // 跳过一张系统卡，记一条跳过；撤销后回来
    const sys = b.plan.items.find((x: { lane: string }) => x.lane === "5") ?? b.plan.items.at(-1);
    r = await ops.call("POST", `/api/ops/plan/items/${sys.id}/remove`);
    expect(r.json()).toMatchObject({ kind: "跳过" });
    b = await get();
    expect(b.plan.skipped.map((x: { id: number }) => x.id)).toContain(sys.id);
    expect((await db.select().from(skip).where(eq(skip.planItemId, sys.id))).length).toBe(1);
    await ops.call("POST", `/api/ops/plan/items/${sys.id}/restore`);
    b = await get();
    expect(b.plan.items.some((x: { id: number }) => x.id === sys.id)).toBe(true);
    expect((await db.select().from(skip).where(eq(skip.planItemId, sys.id))).length).toBe(0);

    // ↓：今天最后一站再按挪到明天开头（今天是周日就是最后一站，报错）
    const last = b.plan.items.filter((x: { disp: number }) => x.disp === today).at(-1);
    r = await ops.call("POST", `/api/ops/plan/items/${last.id}/move`, { dir: 1 });
    if (today < 6) {
      expect(r.json().day).toBe(today + 1);
      b = await get();
      expect(b.plan.items.filter((x: { disp: number }) => x.disp === today + 1)[0].id).toBe(last.id);
    } else expect(r.statusCode).toBe(409);
    if (today > 0) {
      const first = b.plan.items.filter((x: { disp: number }) => x.disp === today)[0];
      expect((await ops.call("POST", `/api/ops/plan/items/${first.id}/move`, { dir: -1 })).statusCode).toBe(409);
    }

    // 手动加店：名额满了先返回会被挤掉的卡，force 再挤；手动卡移出不记跳过
    // 挑一家不会被系统排进来的茶饮店（不是候选），免得补名额时先被排进去
    const [pick] = await db.select({ code: store.code }).from(store).innerJoin(district, eq(district.id, store.districtId))
      .where(and(eq(district.name, "示例东区"), eq(store.status, "在营"), eq(store.bizType, "tea"), sql`coalesce(${store.scale}, '') <> '全国连锁'`)).limit(1);
    r = await ops.call("POST", "/api/ops/plan/items", body({ store: pick!.code }));
    const cap = b.quota.slice(today).reduce((x: number, y: number) => x + y, 0);
    if (b.plan.items.length >= cap) {
      expect(r.json()).toMatchObject({ full: true });
      if (r.json().victim) {
        expect(r.json().victim.lane).not.toBe("1");
        r = await ops.call("POST", "/api/ops/plan/items", body({ store: pick!.code, force: true }));
        expect(r.json().squeezed).toBeTruthy();
      } else {
        // 剩下的都是 ①：没得挤，force 也不加；加名额后再加
        expect((await ops.call("POST", "/api/ops/plan/items", body({ store: pick!.code, force: true }))).json()).toMatchObject({ full: true, victim: null });
        await ops.call("POST", "/api/ops/plan/quota", body({ quota: b.quota.map((v: number, d: number) => (d === today ? v + 10 : v)) }));
        b = await get();
        r = await ops.call("POST", "/api/ops/plan/items", body({ store: pick!.code }));
        if (r.json().full) r = await ops.call("POST", "/api/ops/plan/items", body({ store: pick!.code, force: true }));
      }
    }
    const mid = r.json().id;
    b = await get();
    expect(b.plan.items.find((x: { id: number }) => x.id === mid)).toMatchObject({ lane: "m", source: "手动" });
    expect((await ops.call("POST", "/api/ops/plan/items", body({ store: pick!.code }))).statusCode).toBe(409);
    expect((await ops.call("POST", `/api/ops/plan/items/${mid}/remove`)).json()).toMatchObject({ kind: "移出" });
    // 别人片区的店加不进来
    const [other] = await db.select({ code: store.code }).from(store).innerJoin(districtOwner, eq(districtOwner.districtId, store.districtId))
      .where(eq(districtOwner.salespersonId, direct.id)).limit(1);
    expect((await ops.call("POST", "/api/ops/plan/items", body({ store: other!.code }))).statusCode).toBe(409);

    // 顺路重排：卡数不变；恢复后 ① 排最前
    const n1 = b.plan.items.length - 1; // 刚移出了手动卡
    expect((await ops.call("POST", "/api/ops/plan/route", body())).statusCode).toBe(200);
    b = await get();
    expect(b.plan.routeSorted).toBe(true);
    expect(b.plan.items.length).toBe(n1);
    expect(n0).toBeGreaterThan(0);
    await ops.call("POST", "/api/ops/plan/unroute", body());
    b = await get();
    expect(b.plan.routeSorted).toBe(false);
    expect(b.plan.items[0].lane).toBe("1");
  });

  it("改某天名额只影响当天，可撤销；手动卡重排不改天；计划外打卡不算完成，上周的打卡也不算", async () => {
    const ops = await login(app, PHONE["测试·城市运营"]!, password);
    const get = async () => (await ops.call("GET", "/api/ops/plan?city=SL&sp=SL-P-001")).json();
    let b = await get();
    const today: number = b.week.today;
    // 周日只剩一天，跨天的断言没有意义
    if (today >= 6) return;
    type C = { id: number; disp: number; lane: string; source: string; store: { code: string }; done: unknown };
    const other = today + 1;
    // 把明天压成超名额（名额改成 0 且放一张手动卡），再改今天，明天的卡不能被碰
    const ids = (d: number) => b.plan.items.filter((x: C) => x.disp === d).map((x: C) => x.id).sort();
    const q0 = [...b.quota];
    q0[other] = Math.max(0, ids(other).length - 1);
    await db.update(quota).set({ d1: q0[0], d2: q0[1], d3: q0[2], d4: q0[3], d5: q0[4], d6: q0[5], d7: q0[6] }).where(and(eq(quota.salespersonId, rep.id), eq(quota.weekMonday, ymd(mondayAt(new Date())))));
    b = await get();
    const tomorrow = ids(other);
    let r = await ops.call("POST", "/api/ops/plan/quota", body({ day: today, delta: 1 }));
    expect(r.statusCode).toBe(200);
    expect(r.json().old).toEqual(q0);
    b = await get();
    expect(ids(other)).toEqual(tomorrow);
    // 减明天的名额才动明天；撤销后卡和名额都回来
    r = await ops.call("POST", "/api/ops/plan/quota", body({ day: other, delta: -1 }));
    const out = r.json();
    const before = out.old as number[];
    if (out.removed.length) {
      b = await get();
      expect(ids(other)).not.toEqual(tomorrow);
      const u = await ops.call("POST", "/api/ops/plan/quota/undo", body({ quota: before, added: out.added.map((x: { id: number }) => x.id), removed: out.removed.map((x: { id: number }) => x.id) }));
      expect(u.statusCode).toBe(200);
      b = await get();
      expect(b.quota).toEqual(before);
      expect(ids(other)).toEqual(tomorrow);
    }
    // 手动加到指定的一天，重排后还在那天
    const inPlan = new Set(b.plan.items.map((x: C) => x.store.code));
    const free = S.slice(6).find((s) => !inPlan.has(s.code))!;
    await ops.call("POST", "/api/ops/plan/quota", body({ day: other, delta: 1 }));
    b = await get();
    const free2 = S.slice(6).find((s) => !new Set(b.plan.items.map((x: C) => x.store.code)).has(s.code)) ?? free;
    const add = await ops.call("POST", "/api/ops/plan/items", body({ store: free2.code, day: other, force: true }));
    expect(add.statusCode).toBe(200);
    expect(add.json().day).toBe(other);
    expect((await ops.call("POST", "/api/ops/plan/route", body())).statusCode).toBe(200);
    b = await get();
    expect(b.plan.items.find((x: C) => x.id === add.json().id).disp).toBe(other);
    await ops.call("POST", "/api/ops/plan/unroute", body());
    // 计划外打卡（比如加卡之前就跑了）和上周的打卡都不算这张卡完成
    const [u] = await db.select().from(appUser).limit(1);
    const lastWeek = new Date(mondayAt(new Date()).getTime() - 2 * 86400_000);
    await db.insert(checkin).values([
      { code: "SL-K-Q000001", clientId: randomUUID(), storeId: free2.id, salespersonId: rep.id, userId: u!.id, deviceTime: new Date(), lng: 116.7, lat: 39.6, inPlan: false, answers: {} },
      { code: "SL-K-Q000002", clientId: randomUUID(), storeId: free2.id, salespersonId: rep.id, userId: u!.id, deviceTime: lastWeek, lng: 116.7, lat: 39.6, inPlan: true, answers: {} },
    ]);
    b = await get();
    expect(b.plan.items.find((x: C) => x.id === add.json().id).done).toBeNull();
  });

  it("交接：原来未分配的区县立即交给某人，这个区县的 ① ② 排进他本周计划的今天", async () => {
    const ops = await login(app, PHONE["测试·城市运营"]!, password);
    const [A] = S;
    const [d] = await db.select().from(district).where(eq(district.id, A!.districtId!));
    expect((await ops.call("POST", "/api/ops/handovers", { district: d!.code, to: null, mode: "立即" })).statusCode).toBe(200);
    const r = await ops.call("POST", "/api/ops/handovers", { district: d!.code, to: direct.code, mode: "立即" });
    expect(r.statusCode).toBe(200);
    expect(r.json().movedCards).toBeGreaterThan(0);
    const [p] = await db.select().from(plan).where(and(eq(plan.salespersonId, direct.id), eq(plan.weekMonday, ymd(mondayAt(new Date())))));
    const its = await db.select().from(planItem).where(and(eq(planItem.planId, p!.id), eq(planItem.source, "交接")));
    expect(its.some((x) => x.storeId === A!.id && x.lane === "1")).toBe(true);
  });
});

describe("只自动排单店", () => {
  it("本地多店不进自动候选、上周没跑的不进下周、信号单列；运营可以手动加", async () => {
    const [M] = (await db.select({ s: store }).from(store).innerJoin(district, eq(district.id, store.districtId))
      .innerJoin(districtOwner, and(eq(districtOwner.districtId, district.id), isNull(districtOwner.validTo)))
      .where(and(eq(districtOwner.salespersonId, rep.id), eq(store.status, "在营"), eq(store.bizType, "coffee"), eq(store.scale, "本地多店"))).limit(1)).map((x) => x.s);
    await db.insert(storeMonth).values({ storeId: M!.id, month: "2025-11", name: M!.name, tel: "0000-7654321", photoCount: 9, hours: "09:00-21:00", collectedOn: "2025-11-02" });
    const [c] = await db.insert(customer).values({ code: "SL-C-TMULTI", cityId, shipCity: "示例市", canonicalName: "多店客", kind: "终端" }).returning();
    await db.insert(customerStore).values({ customerId: c!.id, storeId: M!.id, verdict: "已匹配", judgedBy: "人工", judgedAt: new Date() });
    await db.insert(storeTagMonth).values({ storeId: M!.id, month: "2025-09", tagKey: "coop", value: "coop_milk_only", source: "ledger" });
    await db.insert(signal).values({ customerId: c!.id, month: "2025-09", kind: "断档", reason: "断档 10 天", value: { gap: 10 } });

    const at = T("2025-12-08T09:00:00");
    expect((await candidates(db, cityId, rep.id, "2025-12-08", at, 10_000)).items.some((x) => x.storeId === M!.id)).toBe(false);
    expect((await opsSignals(db, cityId)).find((x) => x.customer === "多店客")).toMatchObject({ why: expect.stringContaining("本地多店") });

    // 规则改之前排进来的多店 ① 没跑：结算回候选池，不进下周
    const [p] = await db.insert(plan).values({ salespersonId: rep.id, weekMonday: "2025-12-08", status: "已发布", publishedAt: at }).returning();
    const [it] = await db.insert(planItem).values({ planId: p!.id, storeId: M!.id, lane: "1", reason: "断档 10 天", weekday: 1, seq: 0 }).returning();
    const next = await db.transaction((t) => ensurePlan(t as unknown as Db, cityId, rep.id, "2025-12-15", T("2025-12-15T09:00:00")));
    expect((await db.select().from(planItem).where(eq(planItem.id, it!.id)))[0]).toMatchObject({ status: "未完成", settleResult: "回候选池" });
    expect((await db.select().from(planItem).where(eq(planItem.planId, next!.id))).some((x) => x.storeId === M!.id)).toBe(false);

    // 手动加：本地多店可以
    const o = await login(app, PHONE["测试·城市运营"]!, password);
    const r = await o.call("POST", "/api/ops/plan/items", { city: "SL", sp: rep.code, week: "cur", store: M!.code, force: true });
    expect(r.statusCode).toBe(200);
    expect(r.json().id).toEqual(expect.any(Number));
  });
});
