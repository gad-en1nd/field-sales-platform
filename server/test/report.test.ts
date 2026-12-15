import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { Db } from "../src/db/client.ts";
import { appUser, checkin, dayLog, district, plan, planItem, recording, salesperson, store } from "../src/db/schema/index.ts";
import { mondayAt, ymd } from "../src/domain/week.ts";
import { freshDb, login, PHONE } from "./helpers.ts";

// 日报周报。数据造在上周，结果不随今天星期几变
let db: Db, pool: { end(): Promise<void> }, password: string, app: ReturnType<typeof buildApp>;
const H = 3600_000, DAY = 24 * H;
const last = mondayAt(new Date(), -1);
const at = (d: number, h: number) => new Date(last.getTime() + d * DAY + h * H);
let n = 0;

beforeAll(async () => {
  ({ db, pool, password } = await freshDb());
  app = buildApp(db);
  const [sp] = await db.select().from(salesperson).where(eq(salesperson.name, "销售甲"));
  const [u] = await db.select().from(appUser).limit(1);
  const ss = await db.select({ id: store.id }).from(store).innerJoin(district, eq(district.id, store.districtId))
    .where(and(eq(district.name, "示例东区"), eq(store.status, "在营"))).limit(4);
  const [A, B, C, D] = ss.map((s) => s.id);
  const [p] = await db.insert(plan).values({ salespersonId: sp!.id, weekMonday: ymd(last), status: "已发布" }).returning();
  const [iA, iB] = await db.insert(planItem).values([
    { planId: p!.id, storeId: A!, lane: "1", weekday: 1, reason: "断档 12 天", status: "已打卡" },
    { planId: p!.id, storeId: B!, lane: "3", weekday: 2, status: "已打卡" },
    { planId: p!.id, storeId: C!, lane: "2", weekday: 3, status: "待拜访" },
    { planId: p!.id, storeId: D!, lane: "5", weekday: 4, status: "跳过" }, // 跳过的不算安排
  ]).returning();
  const ck = (o: Partial<typeof checkin.$inferInsert> & { storeId: number; t: Date }) => db.insert(checkin).values({
    code: `SL-K-R${String(++n).padStart(6, "0")}`, clientId: randomUUID(), salespersonId: sp!.id, userId: u!.id,
    deviceTime: o.t, serverTime: o.t, lng: 116.7, lat: 39.6, accuracyM: 20, distanceM: 30, inPlan: true, reviewStatus: "无需", result: "meet_yes", answers: {}, ...o,
  }).returning();
  const [a1] = await ck({ storeId: A!, t: at(0, 10), planItemId: iA!.id, answers: { milk: ["示例奶二"], need: ["价格", "暂无"] } });
  await ck({ storeId: A!, t: at(0, 11), planItemId: iA!.id, result: "follow", promisedDate: ymd(at(9, 0)), answers: { contact_name: "王老板", need: ["价格"] } }); // 同店同日，合并
  await ck({ storeId: B!, t: at(3, 15), planItemId: iB!.id, result: "absent", gapReason: "库存还够" }); // 周二的卡周四跑
  await ck({ storeId: D!, t: at(1, 9), inPlan: false, reviewStatus: "驳回", rejectReason: "不在店里", reviewFlags: ["距离异常"] });
  await db.insert(recording).values({ clientId: randomUUID(), storeId: A!, salespersonId: sp!.id, checkinId: a1!.id, visitDate: ymd(at(0, 10)),
    startedAt: at(0, 10), durationS: 120, status: "已上传", expiresOn: "2026-06-01" });
});
afterAll(async () => { await app.close(); await pool.end(); });

const as = (name: string) => login(app, PHONE[name]!, password);

describe("日报周报", () => {
  it("个人：每天的安排与完成、合并同店同日、驳回不算、周报五块", async () => {
    const ops = await as("测试·城市运营");
    const r = await ops.call("GET", `/api/ops/report?city=SL&week=${ymd(last)}&sp=SL-P-001`);
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.week).toMatchObject({ monday: ymd(last), today: 7, current: false });
    const me = b.people.find((p: { name: string }) => p.name === "销售甲");
    expect(me.areas).toEqual(expect.arrayContaining(["示例东区", "示例南区", "示例新区"]));
    const [mon, tue, , thu] = me.days;
    expect(mon).toMatchObject({ plan: 1, doneBy: 1, visits: 1, recN: 1, recSeconds: 120 });
    expect(tue).toMatchObject({ plan: 1, doneBy: 0, visits: 0, rejected: 1 });
    expect(thu).toMatchObject({ plan: 0, visits: 1 });

    const w = b.report;
    expect(w).toMatchObject({ cap: 20, planN: 3, doneN: 2, visits: 2, outPlan: 0, rejected: 1, follow: 1, absent: 1, back: 0 });
    expect(w.pendRate).toBeCloseTo(1 / 4);
    expect(w.recRate).toBeCloseTo(1 / 2);
    expect(w.lanes).toEqual([{ lane: "1", done: 1, total: 1 }, { lane: "2", done: 0, total: 1 }, { lane: "3", done: 1, total: 1 }]);
    expect(w.needs).toEqual([["价格", 1]]); // 合并后只算周一最后一次；“暂无”不计
    expect(w.milk).toEqual([["示例奶二", 1]]); // 门店档案跨次保留
    expect(w.gaps).toEqual([["库存还够", 1]]);
    expect(w.must).toHaveLength(1);
    expect(w.must[0].salesperson).toBe("销售甲");
    expect(w.follows).toEqual([{ store: expect.any(String), date: ymd(at(9, 0)) }]);

    // 日记录：周日到周一倒序；周二有没跑的卡和被驳回的计划外打卡
    expect(b.days.map((d: { d: number }) => d.d)).toEqual([6, 5, 4, 3, 2, 1, 0]);
    const t = b.days.find((d: { d: number }) => d.d === 1);
    expect(t.stores).toHaveLength(2);
    expect(t.stores[0]).toMatchObject({ lane: "3", checks: [] });
    expect(t.stores[1]).toMatchObject({ lane: null, checks: [{ review: "驳回", inPlan: false }] });
    const m = b.days.find((d: { d: number }) => d.d === 0);
    expect(m.stores[0]).toMatchObject({ lane: "1", reason: "断档 12 天" });
    expect(m.stores[0].checks).toHaveLength(2);
    expect(m.stores[0].checks[0].recordings).toEqual({ n: 1, seconds: 120 });
    expect(b.history).toEqual([]);
  });

  it("冻结：往周第一次读到时存下，之后补进来的打卡不改日记录和周报", async () => {
    const ops = await as("测试·城市运营");
    const [sp] = await db.select().from(salesperson).where(eq(salesperson.name, "销售甲"));
    const [u] = await db.select().from(appUser).limit(1);
    const [s] = await db.select({ id: store.id }).from(store).where(eq(store.status, "在营")).limit(1);
    await ops.call("GET", `/api/ops/report?city=SL&week=${ymd(last)}`); // 全员那份也先冻结
    await db.insert(checkin).values({ code: "SL-K-R999999", clientId: randomUUID(), salespersonId: sp!.id, userId: u!.id, storeId: s!.id,
      deviceTime: at(0, 15), serverTime: at(0, 15), lng: 116.7, lat: 39.6, inPlan: false, reviewStatus: "无需", result: "meet_no", answers: {} });
    const b = (await ops.call("GET", `/api/ops/report?city=SL&week=${ymd(last)}&sp=SL-P-001`)).json();
    const me = b.people.find((p: { name: string }) => p.name === "销售甲");
    expect(me.days[0]).toMatchObject({ visits: 1, quota: 4 });
    expect(b.report).toMatchObject({ visits: 2, outPlan: 0 });
    expect(b.week.frozen).toBe(true);
    const logs = await db.select().from(dayLog).where(eq(dayLog.salespersonId, sp!.id));
    expect(logs.filter((x) => x.frozenAt).length).toBe(7);
  });

  it("全员：本周带往前 4 周的整体周报；销售看不了；week 要给周一", async () => {
    const ops = await as("测试·城市运营");
    const b = (await ops.call("GET", "/api/ops/report?city=SL")).json();
    expect(b.week.current).toBe(true);
    expect(b.days).toEqual([]);
    expect(b.history).toHaveLength(4);
    expect(b.history[0]).toMatchObject({ monday: ymd(last), report: { planN: 3, doneN: 2, visits: 2 } });
    expect((await ops.call("GET", `/api/ops/report?city=SL&week=${ymd(at(2, 0))}`)).statusCode).toBe(400);
    expect((await ops.call("GET", `/api/ops/report?city=SL&week=${ymd(mondayAt(new Date(), 1))}`)).statusCode).toBe(400);
    const s = await as("测试·销售甲");
    expect((await s.call("GET", "/api/ops/report?city=SL")).statusCode).toBe(403);
  });
});
