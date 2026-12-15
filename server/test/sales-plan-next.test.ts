import { and, eq, notInArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.ts";
import type { Db } from "../src/db/client.ts";
import { district, plan, planItem, salesperson, skip, store } from "../src/db/schema/index.ts";
import { DRAFT_OPEN_DAY, mondayAt, ymd } from "../src/domain/week.ts";
import { freshDb, login, PHONE } from "./helpers.ts";

// 下周草稿也归销售自己排：草稿生成后就能改，周一照常发布，改过的卡带进本周
const DAY = 86_400_000, HOUR = 3_600_000;
const MON = mondayAt().getTime(), NEXT = ymd(mondayAt(new Date(), 1));
const at = (ms: number) => vi.setSystemTime(new Date(ms));
let db: Db, pool: { end(): Promise<void> }, password: string, app: ReturnType<typeof buildApp>;
let others: (typeof store.$inferSelect)[], rep: typeof salesperson.$inferSelect;

beforeAll(async () => {
  ({ db, pool, password } = await freshDb());
  app = buildApp(db);
  others = (await db.select({ s: store }).from(store).innerJoin(district, eq(district.id, store.districtId))
    .where(and(eq(district.name, "示例北区"), eq(store.status, "在营"), notInArray(store.scale, ["全国连锁"]))).limit(3)).map((x) => x.s);
  [rep] = await db.select().from(salesperson).where(eq(salesperson.name, "销售甲")) as [typeof salesperson.$inferSelect];
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await app.close(); await pool.end(); });

const as = (name: string) => login(app, PHONE[name]!, password);
const fake = () => vi.useFakeTimers({ toFake: ["Date"] });
const nextPlan = async () => (await db.select().from(plan).where(and(eq(plan.salespersonId, rep.id), eq(plan.weekMonday, NEXT))))[0];

describe("销售自己排下周草稿", () => {
  it("到生成日前没有草稿：看得到“没开”，改不了", async () => {
    fake(); at(MON + 2 * DAY + 10 * HOUR); // 周三
    const s = await as("测试·销售甲");
    expect((await s.call("GET", "/api/sales/home")).json().week.nextOpen).toBe(false);
    const r = (await s.call("GET", "/api/sales/plan?week=next")).json();
    expect(r).toMatchObject({ open: false, plan: null });
    expect(r.week.today).toBe(-1);
    const add = await s.call("POST", "/api/sales/plan/items", { store: others[0]!.code, day: 0, week: "next" });
    expect(add.statusCode).toBe(409);
    expect(await nextPlan()).toBeUndefined();
  });

  it("到生成日起：加别人片区的店、删系统卡、改天、顺路重排都行；运营看得到；别人动不了", async () => {
    fake(); at(MON + DRAFT_OPEN_DAY * DAY + 10 * HOUR);
    const s = await as("测试·销售甲");
    expect((await s.call("GET", "/api/sales/home")).json().week.nextOpen).toBe(true);
    const r0 = (await s.call("GET", "/api/sales/plan?week=next")).json();
    expect(r0.open).toBe(true);
    expect(r0.plan.status).toBe("草稿");
    expect(r0.week.monday).toBe(NEXT);
    const sys = r0.plan.items as { id: number; disp: number; source: string }[];
    expect(sys.length).toBeGreaterThan(0);

    // 下周一（day 0）也能加：下周还没开始，七天都能排
    const add = await s.call("POST", "/api/sales/plan/items", { store: others[0]!.code, day: 0, week: "next" });
    expect(add.statusCode, add.body).toBe(200);
    const [mine] = await db.select().from(planItem).where(eq(planItem.id, add.json().id));
    expect(mine).toMatchObject({ planId: (await nextPlan())!.id, salesEdit: "添加", weekday: 1, source: "手动" });
    // 不传 week 的旧调用仍是本周
    const [cur] = await db.select().from(plan).where(and(eq(plan.salespersonId, rep.id), eq(plan.weekMonday, ymd(mondayAt()))));
    expect(cur).toBeDefined();

    const rm = await s.call("POST", `/api/sales/plan/items/${sys[0]!.id}/remove`);
    expect(rm.json()).toMatchObject({ ok: true, kind: "跳过" });
    expect((await db.select().from(skip).where(eq(skip.planItemId, sys[0]!.id)))[0]!.weekMonday).toBe(NEXT);
    expect((await s.call("POST", `/api/sales/plan/items/${sys[0]!.id}/restore`)).statusCode).toBe(200);

    const mv = await s.call("POST", `/api/sales/plan/items/${sys[1]!.id}/move`, { day: 6 });
    expect(mv.json()).toMatchObject({ ok: true, day: 6 });
    expect((await db.select().from(planItem).where(eq(planItem.id, sys[1]!.id)))[0]).toMatchObject({ weekday: 7, salesEdit: "挪动" });
    expect((await s.call("POST", "/api/sales/plan/route", { week: "next" })).statusCode).toBe(200);
    expect((await nextPlan())!.status).toBe("草稿"); // 改草稿不会提前发布

    const ops = await as("测试·城市运营");
    const op = (await ops.call("GET", `/api/ops/plan?city=SL&sp=${rep.code}&week=next`)).json();
    expect(op.plan.items.find((i: { id: number }) => i.id === mine!.id).salesEdit).toBe("添加");
    const other = await as("测试·直管");
    expect((await other.call("POST", `/api/sales/plan/items/${mine!.id}/remove`)).statusCode).toBe(404);
    expect((await other.call("GET", "/api/sales/plan?week=next")).json().plan.items.some((i: { id: number }) => i.id === mine!.id)).toBe(false);
    // 下周的卡还没发布：现在不能凭它在外区店打卡
    expect((await s.call("GET", `/api/stores/${others[0]!.code}`)).json().canCheckin).toBe(false);
  });

  it("下周一发布：销售排的卡原样进本周，外区店能打卡；上周的卡不能再改", async () => {
    fake(); at(MON + 7 * DAY + 8 * HOUR); // 下周一
    const s = await as("测试·销售甲");
    const home = (await s.call("GET", "/api/sales/home")).json();
    expect(home.week.monday).toBe(NEXT);
    const card = home.plan.items.find((i: { store: { code: string } }) => i.store.code === others[0]!.code);
    expect(card).toMatchObject({ salesEdit: "添加", disp: 0 });
    expect((await nextPlan())!.status).toBe("已发布");
    expect((await s.call("GET", `/api/stores/${others[0]!.code}`)).json().canCheckin).toBe(true);
    // 上一周（原来的本周）的卡：往周不能改
    const [old] = await db.select().from(plan).where(and(eq(plan.salespersonId, rep.id), eq(plan.weekMonday, ymd(new Date(MON)))));
    const [oi] = await db.select().from(planItem).where(eq(planItem.planId, old!.id)).limit(1);
    if (oi) expect((await s.call("POST", `/api/sales/plan/items/${oi.id}/move`, { dir: 1 })).statusCode).toBe(409);
  });
});
