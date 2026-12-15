import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, notInArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { Db } from "../src/db/client.ts";
import { district, plan, planItem, salesperson, skip, store } from "../src/db/schema/index.ts";
import { isoWeekday, mondayAt, ymd } from "../src/domain/week.ts";
import { localStore, setMediaStore } from "../src/media/store.ts";
import { freshDb, login, PHONE } from "./helpers.ts";

// 销售自己排计划：本城任意门店能加、占名额可超不挤卡、即时生效、运营看得到也能改；排进计划的外区店能打卡
let db: Db, pool: { end(): Promise<void> }, password: string, app: ReturnType<typeof buildApp>;
let mine: (typeof store.$inferSelect)[], others: (typeof store.$inferSelect)[], rep: typeof salesperson.$inferSelect;
const today = isoWeekday() - 1;

beforeAll(async () => {
  ({ db, pool, password } = await freshDb());
  setMediaStore(localStore(mkdtempSync(join(tmpdir(), "fo-media-")), "test-secret"));
  app = buildApp(db);
  const inD = (name: string, n: number) => db.select({ s: store }).from(store).innerJoin(district, eq(district.id, store.districtId))
    .where(and(eq(district.name, name), eq(store.status, "在营"), notInArray(store.scale, ["全国连锁"]))).limit(n);
  mine = (await inD("示例东区", 8)).map((x) => x.s);
  others = (await inD("示例北区", 6)).map((x) => x.s);
  [rep] = await db.select().from(salesperson).where(eq(salesperson.name, "销售甲")) as [typeof salesperson.$inferSelect];
});
afterAll(async () => { setMediaStore(null); await app.close(); await pool.end(); });

const as = (name: string) => login(app, PHONE[name]!, password);
const live = async () => {
  const [p] = await db.select().from(plan).where(and(eq(plan.salespersonId, rep.id), eq(plan.weekMonday, ymd(mondayAt()))));
  return db.select().from(planItem).where(and(eq(planItem.planId, p!.id), notInArray(planItem.status, ["跳过", "失效"])));
};
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB0gAAAAASUVORK5CYII=", "base64");

describe("销售自己排计划", () => {
  it("加别人片区的店：即时生效、标销售添加，运营端看得到；加进来后能打卡；同一家不能加两次", async () => {
    const s = await as("测试·销售甲");
    await s.call("GET", "/api/sales/home");
    const x = others[0]!;
    // 没排进计划前，外区店不能打卡
    expect((await s.call("POST", "/api/sales/uploads", { kind: "photo", contentType: "image/png", purpose: "checkin", store: x.code })).statusCode).toBe(403);
    const r = await s.call("POST", "/api/sales/plan/items", { store: x.code, day: today });
    expect(r.statusCode).toBe(200);
    const home = (await s.call("GET", "/api/sales/home")).json();
    const card = home.plan.items.find((i: { store: { code: string } }) => i.store.code === x.code);
    expect(card).toMatchObject({ source: "手动", salesEdit: "添加", disp: today, lane: "m" });
    const ops = await as("测试·城市运营");
    const op = (await ops.call("GET", `/api/ops/plan?city=SL&sp=${rep.code}&week=cur`)).json();
    expect(op.plan.items.find((i: { id: number }) => i.id === card.id).salesEdit).toBe("添加");
    expect((await s.call("POST", "/api/sales/plan/items", { store: x.code, day: today })).statusCode).toBe(409);
    expect((await s.call("GET", `/api/stores/${x.code}`)).json().canCheckin).toBe(true);
    // 打卡：传照片、交打卡，算计划内
    const t = await s.call("POST", "/api/sales/uploads", { kind: "photo", contentType: "image/png", purpose: "checkin", store: x.code });
    expect(t.statusCode).toBe(200);
    const ticket = t.json();
    expect((await app.inject({ method: "PUT", url: ticket.url, headers: ticket.headers, payload: PNG, cookies: { fo_session: s.token } })).statusCode).toBe(200);
    const at = new Date();
    const k = await s.call("POST", "/api/sales/checkins", {
      clientId: randomUUID(), store: x.code, deviceTime: at.toISOString(),
      fix: { lng: x.lng, lat: x.lat + 30 / 111_000, rawLng: x.lng - 0.005, rawLat: x.lat, rawCrs: "wgs84", accuracy: 15 },
      photos: [{ id: ticket.uploadId, takenAt: at.toISOString(), source: "live" }], result: "absent",
    });
    expect(k.statusCode, k.body).toBe(200);
    expect(k.json().inPlan).toBe(true);
  });

  it("那天满了照样加、标超名额，别的卡一张不挤；今天以前的日子不能加", async () => {
    const s = await as("测试·销售甲");
    const before = await live();
    const home = (await s.call("GET", "/api/sales/home")).json();
    const onToday = home.plan.items.filter((i: { disp: number }) => i.disp === today).length;
    const q = home.quota[today] as number;
    let over = false;
    for (let k = 0; k <= Math.max(0, q - onToday); k++) {
      const r = await s.call("POST", "/api/sales/plan/items", { store: mine[k]!.code, day: today });
      expect(r.statusCode).toBe(200);
      over = r.json().over;
    }
    expect(over).toBe(true);
    const after = await live();
    expect(after.length).toBe(before.length + Math.max(0, q - onToday) + 1);
    for (const b of before) expect(after.some((a) => a.id === b.id)).toBe(true);
    if (today > 0) expect((await s.call("POST", "/api/sales/plan/items", { store: mine[7]!.code, day: today - 1 })).statusCode).toBe(409);
  });

  it("删卡：系统排的记跳过、自己加的移出，都能撤销；挪卡标销售挪动", async () => {
    const s = await as("测试·销售甲");
    // 塞一张系统卡（今天），保证有得删
    const [p] = await db.select().from(plan).where(and(eq(plan.salespersonId, rep.id), eq(plan.weekMonday, ymd(mondayAt()))));
    const [sys] = await db.insert(planItem).values({ planId: p!.id, storeId: others[2]!.id, lane: "4", reason: "测试", weekday: today + 1, seq: 999 }).returning();
    const rm = await s.call("POST", `/api/sales/plan/items/${sys!.id}/remove`);
    expect(rm.json()).toMatchObject({ ok: true, kind: "跳过" });
    expect((await db.select().from(skip).where(eq(skip.planItemId, sys!.id))).length).toBe(1);
    expect((await s.call("POST", `/api/sales/plan/items/${sys!.id}/restore`)).statusCode).toBe(200);
    expect((await db.select().from(planItem).where(eq(planItem.id, sys!.id)))[0]!.status).toBe("待拜访");

    const add = (await s.call("POST", "/api/sales/plan/items", { store: others[3]!.code, day: today })).json();
    expect((await s.call("POST", `/api/sales/plan/items/${add.id}/remove`)).json().kind).toBe("移出");
    const [gone] = await db.select().from(planItem).where(eq(planItem.id, add.id));
    expect(gone).toMatchObject({ status: "失效", invalidReason: "销售移出" });

    expect((await s.call("POST", `/api/sales/plan/items/${sys!.id}/move`, { dir: -1 })).statusCode).toBe(200);
    expect((await db.select().from(planItem).where(eq(planItem.id, sys!.id)))[0]!.salesEdit).toBe("挪动");
    if (today < 6) {
      const mv = await s.call("POST", `/api/sales/plan/items/${sys!.id}/move`, { day: 6 });
      expect(mv.json()).toMatchObject({ ok: true, day: 6 });
      expect((await db.select().from(planItem).where(eq(planItem.id, sys!.id)))[0]!.weekday).toBe(7);
    }
    if (today > 0) expect((await s.call("POST", `/api/sales/plan/items/${sys!.id}/move`, { day: today - 1 })).statusCode).toBe(409);
    expect((await s.call("POST", "/api/sales/plan/route")).statusCode).toBe(200);
  });

  it("运营仍能改销售加的卡；别的销售动不了；运营用不了销售的接口", async () => {
    const s = await as("测试·销售甲");
    const add = (await s.call("POST", "/api/sales/plan/items", { store: others[4]!.code, day: today })).json();
    const other = await as("测试·直管");
    expect((await other.call("POST", `/api/sales/plan/items/${add.id}/remove`)).statusCode).toBe(404);
    const ops = await as("测试·城市运营");
    expect((await ops.call("POST", "/api/sales/plan/items", { store: others[5]!.code, day: today })).statusCode).toBe(403);
    expect((await ops.call("POST", `/api/ops/plan/items/${add.id}/remove`)).json().kind).toBe("移出");
    expect((await db.select().from(planItem).where(eq(planItem.id, add.id)))[0]!.invalidReason).toBe("运营移出");
  });
});
