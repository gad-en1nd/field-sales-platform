import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openAt } from "../src/access/actor.ts";
import { buildApp } from "../src/app.ts";
import type { Db } from "../src/db/client.ts";
import { district, districtOwner, handover, plan, planItem, salesperson, store } from "../src/db/schema/index.ts";
import { mondayAt, ymd } from "../src/domain/week.ts";
import { freshDb, login, PHONE } from "./helpers.ts";

// 片区与交接
let db: Db, pool: { end(): Promise<void> }, password: string, app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, pool, password } = await freshDb());
  app = buildApp(db);
});
afterAll(async () => { await app.close(); await pool.end(); });

const as = (name: string) => login(app, PHONE[name]!, password);
const dcode = async (name: string) => (await db.select().from(district).where(eq(district.name, name)))[0]!;
const sp = async (name: string) => (await db.select().from(salesperson).where(eq(salesperson.name, name)))[0]!;
const ownerAt = async (districtId: number, at: Date) =>
  (await db.select().from(districtOwner).where(and(eq(districtOwner.districtId, districtId), openAt(districtOwner.validFrom, districtOwner.validTo, at))))[0]?.salespersonId ?? null;

describe("片区页", () => {
  it("运营看到每个区县的负责人、门店数和销售名单；销售看不了", async () => {
    const ops = await as("测试·城市运营");
    const r = await ops.call("GET", "/api/ops/areas?city=SL");
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.districts).toHaveLength(7);
    const eastArea = b.districts.find((d: { name: string }) => d.name === "示例东区");
    expect(eastArea.owner.name).toBe("销售甲");
    expect(eastArea.stores).toBeGreaterThan(0);
    const rep = b.team.find((t: { name: string }) => t.name === "销售甲");
    expect(rep.districts).toHaveLength(3);
    expect(b.nextMonday).toBe(ymd(mondayAt(new Date(), 1)));

    const s = await as("测试·销售甲");
    expect((await s.call("GET", "/api/ops/areas?city=SL")).statusCode).toBe(403);
    expect((await s.call("POST", "/api/ops/handovers", { district: eastArea.code, to: null, mode: "立即" })).statusCode).toBe(403);
  });
});

describe("改负责人", () => {
  it("下周一生效：本周照常归原负责人，到下周一自然切换；撤销后回到交接前", async () => {
    const ops = await as("测试·城市运营");
    const d = await dcode("示例东区"), rep = await sp("销售甲"), hq = await sp("总部直管");
    const r = await ops.call("POST", "/api/ops/handovers", { district: d.code, to: hq.code, mode: "下周一" });
    expect(r.statusCode).toBe(200);
    const { code, status } = r.json();
    expect(status).toBe("待生效");
    const next = mondayAt(new Date(), 1);
    expect(await ownerAt(d.id, new Date())).toBe(rep.id);
    expect(await ownerAt(d.id, new Date(next.getTime() - 1000))).toBe(rep.id);
    expect(await ownerAt(d.id, next)).toBe(hq.id);

    const areas = (await ops.call("GET", "/api/ops/areas?city=SL")).json();
    const row = areas.districts.find((x: { code: string }) => x.code === d.code);
    expect(row.owner.name).toBe("销售甲");
    expect(row.pending).toMatchObject({ code, to: { name: "总部直管" } });

    expect((await ops.call("POST", `/api/ops/handovers/${code}/cancel`)).statusCode).toBe(200);
    expect(await ownerAt(d.id, next)).toBe(rep.id);
    const rows = await db.select().from(districtOwner).where(eq(districtOwner.districtId, d.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.validTo).toBeNull();
    expect((await ops.call("POST", `/api/ops/handovers/${code}/cancel`)).statusCode).toBe(409);
  });

  it("同区县再改一次：先前没生效的那次被替换；改回原负责人就只是撤销", async () => {
    const ops = await as("测试·城市运营");
    const d = await dcode("示例南区"), rep = await sp("销售甲"), hq = await sp("总部直管");
    const a = (await ops.call("POST", "/api/ops/handovers", { district: d.code, to: hq.code, mode: "下周一" })).json();
    const b = (await ops.call("POST", "/api/ops/handovers", { district: d.code, to: null, mode: "下周一" })).json();
    const [ha] = await db.select().from(handover).where(eq(handover.code, a.code));
    expect(ha!.status).toBe("已撤销");
    expect(await ownerAt(d.id, mondayAt(new Date(), 1))).toBeNull();
    const c = (await ops.call("POST", "/api/ops/handovers", { district: d.code, to: rep.code, mode: "下周一" })).json();
    expect(c.status).toBe("已撤销");
    const [hb] = await db.select().from(handover).where(eq(handover.code, b.code));
    expect(hb!.status).toBe("已撤销");
    expect(await ownerAt(d.id, mondayAt(new Date(), 1))).toBe(rep.id);
    expect((await ops.call("POST", "/api/ops/handovers", { district: d.code, to: rep.code, mode: "立即" })).statusCode).toBe(409);
  });

  it("立即生效：原负责人本周没跑的卡转给接手人，原卡失效；交接清单列出来", async () => {
    const ops = await as("测试·城市运营");
    const d = await dcode("示例东区"), rep = await sp("销售甲"), hq = await sp("总部直管");
    const [s1, s2] = await db.select().from(store).where(eq(store.districtId, d.id)).limit(2);
    const [p] = await db.insert(plan).values({ salespersonId: rep.id, weekMonday: ymd(mondayAt()), status: "已发布" }).returning();
    await db.insert(planItem).values([
      { planId: p!.id, storeId: s1!.id, lane: "1", weekday: 7 },
      { planId: p!.id, storeId: s2!.id, lane: "3", weekday: 7, status: "已打卡" },
    ]);
    const r = (await ops.call("POST", "/api/ops/handovers", { district: d.code, to: hq.code, mode: "立即" })).json();
    expect(r).toMatchObject({ status: "已生效", movedCards: 1 });
    expect(await ownerAt(d.id, new Date())).toBe(hq.id);
    const old = await db.select().from(planItem).where(eq(planItem.planId, p!.id));
    expect(old.find((x) => x.storeId === s1!.id)!.status).toBe("失效");
    const [bp] = await db.select().from(plan).where(and(eq(plan.salespersonId, hq.id), eq(plan.weekMonday, ymd(mondayAt()))));
    const moved = await db.select().from(planItem).where(eq(planItem.planId, bp!.id));
    expect(moved).toMatchObject([{ storeId: s1!.id, source: "交接", fromSpId: rep.id, carriedFromItemId: old.find((x) => x.storeId === s1!.id)!.id }]);

    const areas = (await ops.call("GET", "/api/ops/areas?city=SL")).json();
    const row = areas.districts.find((x: { code: string }) => x.code === d.code);
    expect(row).toMatchObject({ owner: { name: "总部直管" }, pending: null, recent: { code: r.code, movedCards: 1, from: { name: "销售甲" } }, weekStops: 1 });

    // 交接清单：运营、交出的销售都能看；交接说明只有交出的销售能写
    const list = (await ops.call("GET", `/api/handovers/${r.code}`)).json();
    expect(list).toMatchObject({ status: "已生效", from: { name: "销售甲" }, to: { name: "总部直管" }, canEditNote: false });
    expect(list.stores).toBeGreaterThan(0);
    const repSession = await as("测试·销售甲");
    expect((await repSession.call("GET", `/api/handovers/${r.code}`)).json().canEditNote).toBe(true);
    expect((await repSession.call("POST", `/api/handovers/${r.code}/note`, { note: "老板周三下午才在" })).statusCode).toBe(200);
    expect((await ops.call("POST", `/api/handovers/${r.code}/note`, { note: "x" })).statusCode).toBe(403);
    expect((await ops.call("GET", `/api/handovers/${r.code}`)).json().note).toBe("老板周三下午才在");
  });

  it("立即改为未分配：负责人记录关闭，区县接口显示无负责人", async () => {
    const ops = await as("测试·城市运营");
    const d = await dcode("示例西区");
    const r = (await ops.call("POST", "/api/ops/handovers", { district: d.code, to: null, mode: "立即" })).json();
    expect(r.status).toBe("已生效");
    const ds = (await ops.call("GET", "/api/districts?city=SL&geo=0")).json();
    expect(ds.find((x: { code: string }) => x.code === d.code).owner).toBeNull();
    const open = await db.select().from(districtOwner).where(and(eq(districtOwner.districtId, d.id), isNull(districtOwner.validTo)));
    expect(open).toHaveLength(0);
    // 未分配的区县再交给人：没有原负责人
    const hq = await sp("总部直管");
    const r2 = (await ops.call("POST", "/api/ops/handovers", { district: d.code, to: hq.code, mode: "立即" })).json();
    expect((await ops.call("GET", `/api/handovers/${r2.code}`)).json().from).toBeNull();
    expect(await ownerAt(d.id, new Date())).toBe(hq.id);
  });
});
