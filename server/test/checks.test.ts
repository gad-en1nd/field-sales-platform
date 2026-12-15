import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { Db } from "../src/db/client.ts";
import { appUser, checkin, cooldown, district, plan, planItem, salesperson, store } from "../src/db/schema/index.ts";
import { mondayAt, ymd } from "../src/domain/week.ts";
import { freshDb, login, PHONE } from "./helpers.ts";

// 打卡复核
let db: Db, pool: { end(): Promise<void> }, password: string, app: ReturnType<typeof buildApp>;
let seq = 0;
beforeAll(async () => {
  ({ db, pool, password } = await freshDb());
  app = buildApp(db);
});
afterAll(async () => { await app.close(); await pool.end(); });

const as = (name: string) => login(app, PHONE[name]!, password);

/** 在销售甲片区（示例东区）造一条打卡，挂一张本周的计划卡和一条冷却 */
async function makeCheckin(o: { review: string; flags?: string[]; ageDays?: number }) {
  const [sp] = await db.select().from(salesperson).where(eq(salesperson.name, "销售甲"));
  const [u] = await db.select().from(appUser).limit(1);
  const [s] = await db.select({ id: store.id }).from(store).innerJoin(district, eq(district.id, store.districtId))
    .where(eq(district.name, "示例东区")).offset(seq).limit(1);
  let [p] = await db.select().from(plan).where(eq(plan.salespersonId, sp!.id));
  if (!p) [p] = await db.insert(plan).values({ salespersonId: sp!.id, weekMonday: ymd(mondayAt()), status: "已发布" }).returning();
  const [it] = await db.insert(planItem).values({ planId: p!.id, storeId: s!.id, lane: "1", status: o.review === "待复核" ? "已打卡·待复核" : "已打卡" }).returning();
  const t = new Date(Date.now() - (o.ageDays ?? 0) * 86400_000);
  const [c] = await db.insert(checkin).values({
    code: `SL-K-T${String(++seq).padStart(6, "0")}`, clientId: randomUUID(), storeId: s!.id, salespersonId: sp!.id, userId: u!.id,
    deviceTime: t, serverTime: t, lng: 116.7, lat: 39.6, accuracyM: 30, distanceM: 640, inPlan: true, planItemId: it!.id,
    reviewFlags: o.flags ?? [], reviewStatus: o.review, result: "absent", answers: { contact_name: "王老板" },
  }).returning();
  const [cd] = await db.insert(cooldown).values({ storeId: s!.id, until: "2025-12-31", reason: "拜访结果", sourceCheckinId: c!.id }).returning();
  return { c: c!, item: it!, cd: cd! };
}
const itemStatus = async (id: number) => (await db.select().from(planItem).where(eq(planItem.id, id)))[0]!.status;
const cdRevoked = async (id: number) => (await db.select().from(cooldown).where(eq(cooldown.id, id)))[0]!.revokedAt;

describe("打卡复核", () => {
  it("运营看到本城打卡，待复核超过期限的显示超时自动通过；销售看不了", async () => {
    const a = await makeCheckin({ review: "待复核", flags: ["距离异常"] });
    const old = await makeCheckin({ review: "待复核", flags: ["无定位"], ageDays: 6 });
    const ops = await as("测试·城市运营");
    const r = await ops.call("GET", "/api/ops/checkins?city=SL");
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.rules).toMatchObject({ radius: 300, accMax: 150, autoDays: 5 });
    const ra = b.rows.find((x: { code: string }) => x.code === a.c.code);
    expect(ra).toMatchObject({ review: "待复核", flags: ["距离异常"], salesperson: { name: "销售甲" }, store: { district: "示例东区" } });
    expect(ra.autoPassAt).not.toBeNull();
    expect(ra.answers.contact_name).toBe("王老板");
    expect(b.rows.find((x: { code: string }) => x.code === old.c.code).review).toBe("超时自动通过");
    expect((await ops.call("GET", "/api/ops/badges?city=SL")).json()).toEqual({ checks: 1, update: 0, reports: 0 });

    const s = await as("测试·销售甲");
    expect((await s.call("GET", "/api/ops/checkins?city=SL")).statusCode).toBe(403);
    expect((await s.call("POST", `/api/ops/checkins/${a.c.code}/review`, { action: "pass" })).statusCode).toBe(403);
    // 超时自动通过的不能再审
    expect((await ops.call("POST", `/api/ops/checkins/${old.c.code}/review`, { action: "pass" })).statusCode).toBe(409);
  });

  it("通过：记录有效，计划卡从待复核变已打卡；再审 409", async () => {
    const x = await makeCheckin({ review: "待复核", flags: ["定位不准"] });
    const ops = await as("测试·城市运营");
    expect((await ops.call("POST", `/api/ops/checkins/${x.c.code}/review`, { action: "pass" })).statusCode).toBe(200);
    const [c] = await db.select().from(checkin).where(eq(checkin.id, x.c.id));
    expect(c!.reviewStatus).toBe("通过");
    expect(await itemStatus(x.item.id)).toBe("已打卡");
    expect(await cdRevoked(x.cd.id)).toBeNull();
    expect((await ops.call("POST", `/api/ops/checkins/${x.c.code}/review`, { action: "pass" })).statusCode).toBe(409);
  });

  it("驳回必选原因：记录作废、冷却撤销、计划卡回到待拜访；撤销驳回后都回来", async () => {
    const x = await makeCheckin({ review: "待复核", flags: ["行程异常"] });
    const ops = await as("测试·城市运营");
    expect((await ops.call("POST", `/api/ops/checkins/${x.c.code}/review`, { action: "reject" })).statusCode).toBe(400);
    expect((await ops.call("POST", `/api/ops/checkins/${x.c.code}/review`, { action: "reject", reason: "随便写" })).statusCode).toBe(400);
    expect((await ops.call("POST", `/api/ops/checkins/${x.c.code}/review`, { action: "reject", reason: "不在店里" })).statusCode).toBe(200);
    let [c] = await db.select().from(checkin).where(eq(checkin.id, x.c.id));
    expect(c).toMatchObject({ reviewStatus: "驳回", rejectReason: "不在店里" });
    expect(await cdRevoked(x.cd.id)).not.toBeNull();
    expect(await itemStatus(x.item.id)).toBe("待拜访");
    const row = (await ops.call("GET", "/api/ops/checkins?city=SL")).json().rows.find((r: { code: string }) => r.code === x.c.code);
    expect(row).toMatchObject({ review: "驳回", rejectReason: "不在店里" });

    expect((await ops.call("POST", `/api/ops/checkins/${x.c.code}/unreject`)).statusCode).toBe(200);
    [c] = await db.select().from(checkin).where(eq(checkin.id, x.c.id));
    expect(c).toMatchObject({ reviewStatus: "待复核", rejectRevoked: true });
    expect(await cdRevoked(x.cd.id)).toBeNull();
    expect(await itemStatus(x.item.id)).toBe("已打卡·待复核");
    expect((await ops.call("POST", `/api/ops/checkins/${x.c.code}/unreject`)).statusCode).toBe(409);
  });

  it("正常打卡不用复核", async () => {
    const x = await makeCheckin({ review: "无需" });
    const ops = await as("测试·城市运营");
    expect((await ops.call("POST", `/api/ops/checkins/${x.c.code}/review`, { action: "pass" })).statusCode).toBe(409);
  });
});

describe("计划外打卡补入计划", () => {
  /** 造一条本周计划外打卡：这家店这周没有卡 */
  async function offPlan(review = "无需") {
    const [sp] = await db.select().from(salesperson).where(eq(salesperson.name, "销售甲"));
    const [u] = await db.select().from(appUser).limit(1);
    const [s] = await db.select({ id: store.id }).from(store).innerJoin(district, eq(district.id, store.districtId)).where(eq(district.name, "示例东区")).offset(seq + 50).limit(1);
    const t = new Date();
    const [c] = await db.insert(checkin).values({ code: `SL-K-O${String(++seq).padStart(6, "0")}`, clientId: randomUUID(), storeId: s!.id, salespersonId: sp!.id, userId: u!.id,
      deviceTime: t, serverTime: t, lng: 116.7, lat: 39.6, accuracyM: 30, distanceM: 40, inPlan: false, reviewStatus: review, result: "meet_no", answers: {} }).returning();
    const [p] = await db.select().from(plan).where(eq(plan.salespersonId, sp!.id)).orderBy(desc(plan.id)).limit(1);
    return { c: c!, p: p! };
  }

  it("运营补入后才有计划卡并计完成；撤销后回到计划外；待复核的不能补入", async () => {
    const ops = await as("测试·城市运营");
    const { c, p } = await offPlan();
    const rows = (await ops.call("GET", "/api/ops/checkins?city=SL")).json().rows;
    expect(rows.find((x: { code: string }) => x.code === c.code).addable).toBe(true);
    const r = await ops.call("POST", `/api/ops/checkins/${c.code}/add-to-plan`, {});
    expect(r.statusCode).toBe(200);
    expect(r.json().created).toBe(true);
    const [k] = await db.select().from(checkin).where(eq(checkin.id, c.id));
    expect(k).toMatchObject({ inPlan: true });
    const [it] = await db.select().from(planItem).where(and(eq(planItem.planId, p.id), eq(planItem.id, k!.planItemId!)));
    expect(it).toMatchObject({ lane: "m", source: "手动", status: "已打卡" });
    expect((await ops.call("POST", `/api/ops/checkins/${c.code}/add-to-plan`, {})).statusCode).toBe(409);
    expect((await ops.call("POST", `/api/ops/checkins/${c.code}/remove-from-plan`, {})).statusCode).toBe(200);
    const [k2] = await db.select().from(checkin).where(eq(checkin.id, c.id));
    expect(k2).toMatchObject({ inPlan: false, planItemId: null });
    expect(await itemStatus(it!.id)).toBe("失效");
    expect((await ops.call("POST", `/api/ops/checkins/${c.code}/remove-from-plan`, {})).statusCode).toBe(409);
    const pend = await offPlan("待复核");
    expect((await ops.call("POST", `/api/ops/checkins/${pend.c.code}/add-to-plan`, {})).statusCode).toBe(409);
  });

  it("普通计划内打卡不能走撤销补入；复核通过可以撤销回待复核", async () => {
    const ops = await as("测试·城市运营");
    const x = await makeCheckin({ review: "待复核", flags: ["定位不准"] });
    expect((await ops.call("POST", `/api/ops/checkins/${x.c.code}/remove-from-plan`, {})).statusCode).toBe(409);
    await ops.call("POST", `/api/ops/checkins/${x.c.code}/review`, { action: "pass" });
    expect((await ops.call("POST", `/api/ops/checkins/${x.c.code}/unpass`, {})).statusCode).toBe(200);
    expect((await db.select().from(checkin).where(eq(checkin.id, x.c.id)))[0]!.reviewStatus).toBe("待复核");
    expect(await itemStatus(x.item.id)).toBe("已打卡·待复核");
  });
});
