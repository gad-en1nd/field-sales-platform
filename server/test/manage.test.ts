import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { Db } from "../src/db/client.ts";
import { city, store, storeBrand } from "../src/db/schema/index.ts";
import { getSetting } from "../src/domain/settings.ts";
import { freshDb, login, PHONE } from "./helpers.ts";

// 管理界面：账号列表、阈值与规则（按版本存，只有总部能改）、品牌组改名调成员
let db: Db, pool: { end(): Promise<void> }, password: string, app: ReturnType<typeof buildApp>;

describe("管理界面", () => {
  beforeAll(async () => { ({ db, pool, password } = await freshDb()); app = buildApp(db); });
  afterAll(async () => { await app.close(); await pool.end(); });
  const ops = () => login(app, PHONE["测试·城市运营"]!, password);
  const hq = () => login(app, PHONE["测试·总部管理员"]!, password);

  it("账号列表：运营看本城账号，只能管销售；总部还看到总部账号；销售看不了", async () => {
    const r = (await (await ops()).call("GET", "/api/admin/users?city=SL")).json() as { name: string; canManage: boolean; roles: { role: string; spName: string | null }[] }[];
    const by = (n: string) => r.find((u) => u.name === n);
    expect(by("测试·销售甲")).toMatchObject({ canManage: true, roles: [{ role: "sales", spName: "销售甲" }] });
    expect(by("测试·城市运营")!.canManage).toBe(false);
    expect(by("测试·总部管理员")).toBeUndefined();
    const h = (await (await hq()).call("GET", "/api/admin/users?city=SL")).json() as { name: string; canManage: boolean }[];
    expect(h.find((u) => u.name === "测试·总部管理员")?.canManage).toBe(true);
    expect(h.find((u) => u.name === "测试·城市运营")?.canManage).toBe(true);
    const s = await login(app, PHONE["测试·销售甲"]!, password);
    expect((await s.call("GET", "/api/admin/users?city=SL")).statusCode).toBe(403);
  });

  it("销售档案：运营改显示信息、离职连带关身份停账号、恢复在职找回原账号、只删没用过的", async () => {
    const o = await ops();
    const sp = (await o.call("POST", "/api/admin/salespersons", { city: "SL", name: "档案甲" })).json().code as string;
    expect((await o.call("PUT", `/api/admin/salespersons/${sp}`, { name: "档案乙", color: "#123abc", avatarChar: "乙" })).statusCode).toBe(200);
    expect((await o.call("PUT", `/api/admin/salespersons/${sp}`, { color: "red" })).statusCode).toBe(400);
    const list = () => o.call("GET", "/api/admin/salespersons?city=SL").then((r) => r.json() as { code: string; name: string; color: string; status: string; hasAccount: boolean }[]);
    expect((await list()).find((x) => x.code === sp)).toMatchObject({ name: "档案乙", color: "#123abc", status: "在职" });

    const u = await o.call("POST", "/api/admin/users", { name: "档案乙", phone: "10000000021", password: "Init12345", roles: [{ role: "sales", salesperson: sp }] });
    expect(u.statusCode).toBe(200);
    expect((await o.call("DELETE", `/api/admin/salespersons/${sp}`)).json().error).toBe("in_use");
    const s = await login(app, "10000000021", "Init12345");
    const left = await o.call("POST", `/api/admin/salespersons/${sp}/leave`);
    expect(left.json()).toMatchObject({ closedRoles: 1, disabledAccounts: 1 });
    expect((await s.call("GET", "/api/me")).statusCode).toBe(401);
    await expect(login(app, "10000000021", "Init12345")).rejects.toThrow();
    expect((await list()).find((x) => x.code === sp)).toMatchObject({ status: "离职", hasAccount: false });

    expect((await o.call("POST", `/api/admin/salespersons/${sp}/rejoin`)).json().restoredAccounts).toBe(1);
    expect((await login(app, "10000000021", "Init12345")).body.roles).toHaveLength(1);
    expect((await list()).find((x) => x.code === sp)).toMatchObject({ status: "在职", hasAccount: true });

    // 名下有区县的不能标离职
    const rep = (await list()).find((x) => x.name === "销售甲")!.code;
    expect((await o.call("POST", `/api/admin/salespersons/${rep}/leave`)).json().error).toBe("has_districts");

    const spare = (await o.call("POST", "/api/admin/salespersons", { city: "SL", name: "建错的" })).json().code as string;
    expect((await o.call("DELETE", `/api/admin/salespersons/${spare}`)).statusCode).toBe(200);
    expect((await list()).some((x) => x.code === spare)).toBe(false);
    const repSession = await login(app, PHONE["测试·销售甲"]!, password);
    expect((await repSession.call("PUT", `/api/admin/salespersons/${sp}`, { name: "x" })).statusCode).toBe(403);
  });

  it("删除用过的档案：只能删离职的，标成已删除后名单、片区页、门店数据筛选里都不再出现，不能再改或恢复", async () => {
    const o = await ops();
    const sp = (await o.call("POST", "/api/admin/salespersons", { city: "SL", name: "档案丙" })).json().code as string;
    expect((await o.call("POST", "/api/admin/users", { name: "档案丙", phone: "10000000031", password: "Init12345", roles: [{ role: "sales", salesperson: sp }] })).statusCode).toBe(200);
    expect((await o.call("DELETE", `/api/admin/salespersons/${sp}`)).json().error).toBe("in_use"); // 在职的先标离职
    expect((await o.call("POST", `/api/admin/salespersons/${sp}/leave`)).statusCode).toBe(200);
    const del = await o.call("DELETE", `/api/admin/salespersons/${sp}`);
    expect(del.json()).toMatchObject({ ok: true, kept: true });

    const codes = (await o.call("GET", "/api/admin/salespersons?city=SL")).json().map((x: { code: string }) => x.code);
    expect(codes).not.toContain(sp);
    expect((await o.call("GET", "/api/ops/areas?city=SL")).json().team.map((x: { code: string }) => x.code)).not.toContain(sp);
    expect((await o.call("PUT", `/api/admin/salespersons/${sp}`, { name: "x" })).statusCode).toBe(404);
    expect((await o.call("POST", `/api/admin/salespersons/${sp}/rejoin`)).statusCode).toBe(404);
    expect((await o.call("DELETE", `/api/admin/salespersons/${sp}`)).statusCode).toBe(404);
    expect((await o.call("POST", "/api/admin/users", { name: "x", phone: "10000000032", password: "Init12345", roles: [{ role: "sales", salesperson: sp }] })).statusCode).not.toBe(200);
    // 档案行还在、姓名不变，历史照常能显示
    const { salesperson } = await import("../src/db/schema/index.ts");
    const [row] = await db.select().from(salesperson).where(eq(salesperson.code, sp));
    expect(row).toMatchObject({ status: "已删除", name: "档案丙" });
    expect(row!.deletedAt).not.toBeNull();
  });

  it("账号列表：运营能给本城账号加身份（canAddRole），运营号自己不能被运营停用", async () => {
    const r = (await (await ops()).call("GET", "/api/admin/users?city=SL")).json() as { name: string; canManage: boolean; canAddRole: boolean }[];
    expect(r.find((u) => u.name === "测试·城市运营")).toMatchObject({ canManage: false, canAddRole: true });
    expect(r.find((u) => u.name === "测试·销售甲")).toMatchObject({ canManage: true, canAddRole: true });
  });

  it("阈值与规则：运营只读；总部改一次加一版，形状不对、和原来一样都拒绝", async () => {
    const o = await ops();
    const g = (await o.call("GET", "/api/admin/settings")).json();
    expect(g.canEdit).toBe(false);
    expect(g.items.find((x: { key: string }) => x.key === "day_quota")).toMatchObject({ value: [4, 4, 4, 4, 4, 0, 0], version: 1 });
    expect((await o.call("POST", "/api/admin/settings/day_quota", { value: [5, 5, 5, 5, 5, 1, 0] })).statusCode).toBe(403);
    const h = await hq();
    expect((await h.call("POST", "/api/admin/settings/day_quota", { value: [5, 5, 5, 5, 5, 1] })).statusCode).toBe(400);
    expect((await h.call("POST", "/api/admin/settings/day_quota", { value: [4, 4, 4, 4, 4, 0, 0] })).json().error).toBe("unchanged");
    expect((await h.call("POST", "/api/admin/settings/milk_box_tiers", { value: [5, 20, 10] })).statusCode).toBe(400);
    expect((await h.call("POST", "/api/admin/settings/checkin_radius_m", { value: 150.5 })).statusCode).toBe(400);
    expect((await h.call("POST", "/api/admin/settings/drop_ratio", { value: 1.5 })).statusCode).toBe(400);
    expect((await h.call("POST", "/api/admin/settings/nope", { value: 1 })).statusCode).toBe(404);
    expect((await h.call("POST", "/api/admin/settings/day_quota", { value: [5, 5, 5, 5, 5, 1, 0], note: "旺季加名额" })).json()).toEqual({ version: 2 });
    expect((await h.call("POST", "/api/admin/settings/drop_ratio", { value: 0.25 })).statusCode).toBe(200);
    expect((await getSetting<number[]>(db, "day_quota")).value).toEqual([5, 5, 5, 5, 5, 1, 0]);
    const it2 = (await h.call("GET", "/api/admin/settings")).json().items.find((x: { key: string }) => x.key === "day_quota");
    expect(it2).toMatchObject({ version: 2, history: [{ version: 2, note: "旺季加名额", by: "测试·总部管理员" }, { version: 1, note: null }] });
  });

  it("品牌组：新建、改名、调进（从别的组移过来）、移出；全国连锁不能进", async () => {
    const o = await ops();
    const [c] = await db.select().from(city).where(eq(city.code, "SL"));
    const gs = (await o.call("GET", "/api/ops/brand-groups?city=SL")).json() as { id: number; name: string; stores: { code: string; name: string }[] }[];
    expect(gs.length).toBeGreaterThan(0);
    const g0 = gs[0]!, moved = g0.stores[0]!;
    const found = (await o.call("GET", `/api/ops/brand-groups/stores?city=SL&q=${encodeURIComponent(moved.name.slice(0, 3))}`)).json();
    expect(found.some((x: { code: string; groupId: number }) => x.code === moved.code && x.groupId === g0.id)).toBe(true);
    const ng = (await o.call("POST", "/api/ops/brand-groups", { city: "SL", name: "拆出来的组", stores: [moved.code] })).json();
    expect((await o.call("PUT", `/api/ops/brand-groups/${ng.id}`, { name: "新名字" })).statusCode).toBe(200);
    const after = (await o.call("GET", "/api/ops/brand-groups?city=SL")).json() as typeof gs;
    expect(after.find((g) => g.id === ng.id)).toMatchObject({ name: "新名字", stores: [{ code: moved.code, source: "manual" }] });
    expect(after.find((g) => g.id === g0.id)!.stores.some((s) => s.code === moved.code)).toBe(false);
    expect((await o.call("POST", `/api/ops/brand-groups/${ng.id}/members`, { store: moved.code })).statusCode).toBe(409);
    expect((await o.call("POST", `/api/ops/brand-groups/${g0.id}/members`, { store: moved.code })).statusCode).toBe(200);
    expect((await o.call("DELETE", `/api/ops/brand-groups/${g0.id}/members/${moved.code}`)).statusCode).toBe(200);
    const [s] = await db.select().from(store).where(eq(store.code, moved.code));
    expect(await db.select().from(storeBrand).where(and(eq(storeBrand.storeId, s!.id), isNull(storeBrand.validTo)))).toHaveLength(0);
    const [chain] = await db.select().from(store).where(and(eq(store.cityId, c!.id), eq(store.scale, "全国连锁"))).limit(1);
    if (chain) expect((await o.call("POST", `/api/ops/brand-groups/${g0.id}/members`, { store: chain.code })).statusCode).toBe(409);
    const sales = await login(app, PHONE["测试·销售甲"]!, password);
    expect((await sales.call("PUT", `/api/ops/brand-groups/${g0.id}`, { name: "x" })).statusCode).toBe(403);
  });
});
