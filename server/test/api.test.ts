import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, safeErrorLine } from "../src/app.ts";
import { config } from "../src/config.ts";
import type { Db } from "../src/db/client.ts";
import { appUser, authPassword, authSession, checkin, district, districtOwner, salesperson, setting, store } from "../src/db/schema/index.ts";
import { getSetting } from "../src/domain/settings.ts";
import { freshDb, login, PHONE } from "./helpers.ts";

// 测试环境用三种身份的测试账号走一遍权限矩阵。
let db: Db, pool: { end(): Promise<void> }, password: string, app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  ({ db, pool, password } = await freshDb());
  app = buildApp(db);
});
afterAll(async () => { await app.close(); await pool.end(); });

const as = (name: string) => login(app, PHONE[name]!, password);

/** 一家示例东区（销售甲片区）的店、一家示例西区（总部直管片区）的店 */
async function storeIn(districtName: string) {
  const [s] = await db.select({ id: store.id, code: store.code }).from(store)
    .innerJoin(district, eq(district.id, store.districtId)).where(eq(district.name, districtName)).limit(1);
  return s!;
}

async function addCheckin(storeId: number, spName: string, answers: Record<string, unknown>) {
  const [sp] = await db.select().from(salesperson).where(eq(salesperson.name, spName));
  const [u] = await db.select().from(appUser).limit(1);
  await db.insert(checkin).values({
    code: `SL-K-${Math.random().toString(36).slice(2, 9)}`, clientId: randomUUID(), storeId, salespersonId: sp!.id,
    userId: u!.id, deviceTime: new Date(), lng: 116.7, lat: 39.6, answers,
  });
}

describe("登录", () => {
  it("更换账号成功只撤销请求带的旧会话，失败或受待传保护时保留原 Cookie", async () => {
    const old = await as("测试·销售甲"), otherDevice = await as("测试·销售甲");
    const { user } = (await old.call("GET", "/api/me")).json();
    const phone = PHONE["测试·城市运营"];
    const blocked = await old.call("POST", "/api/auth/login", { phone, password, pendingAccount: user.code });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.cookies).toEqual([]);
    expect((await old.call("POST", "/api/auth/login", { phone, password: "wrong" })).statusCode).toBe(401);
    expect((await old.call("GET", "/api/me")).statusCode).toBe(200);

    const switched = await old.call("POST", "/api/auth/login", { phone, password });
    expect(switched.statusCode).toBe(200);
    const cookie = switched.cookies.find((c) => c.name === "fo_session")!;
    const me = await app.inject({ url: "/api/me", cookies: { fo_session: cookie.value } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.phone).toBe(phone);
    expect((await old.call("GET", "/api/me")).statusCode).toBe(401);
    expect((await otherDevice.call("GET", "/api/me")).statusCode).toBe(200);
  });

  it("手机号或密码不对一律同一句话，不暴露账号是否存在", async () => {
    const a = await app.inject({ method: "POST", url: "/api/auth/login", payload: { phone: "10000000009", password: "x" } });
    const b = await app.inject({ method: "POST", url: "/api/auth/login", payload: { phone: PHONE["测试·城市运营"], password: "wrong" } });
    expect([a.statusCode, b.statusCode]).toEqual([401, 401]);
    expect(a.json().message).toBe(b.json().message);
  });

  it("连续输错到上限锁定，锁定期间对的密码也进不去，且回答和号码不存在时一模一样", async () => {
    const phone = PHONE["测试·直管"]!;
    for (let i = 0; i < 6; i++) await app.inject({ method: "POST", url: "/api/auth/login", payload: { phone, password: "wrong-pass1" } });
    const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { phone, password } });
    const none = await app.inject({ method: "POST", url: "/api/auth/login", payload: { phone: "10000000009", password: "x" } });
    expect(r.statusCode).toBe(401);
    expect(r.json()).toEqual(none.json());
    expect(r.headers["set-cookie"]).toBeUndefined();
    const locked = await db.execute<{ l: boolean }>(sql`select locked_until > now() as l from auth_password where user_id = (select id from app_user where phone = ${phone})`);
    expect(locked.rows[0]!.l).toBe(true);
    await db.execute(sql`update auth_password set locked_until = null, failed_count = 0 where user_id = (select id from app_user where phone = ${phone})`);
  });

  it("测试账号在正式环境登录不了", async () => {
    config.allowTestAccounts = false;
    try {
      const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { phone: PHONE["测试·总部管理员"], password } });
      expect(r.statusCode).toBe(401);
    } finally { config.allowTestAccounts = true; }
  });

  it("没登录访问接口 401", async () => {
    expect((await app.inject({ method: "GET", url: "/api/cities" })).statusCode).toBe(401);
  });

  it("并发输错也一次不漏：同时输错到上限照样锁定", async () => {
    const phone = PHONE["测试·直管"]!;
    await Promise.all(Array.from({ length: 6 }, () =>
      app.inject({ method: "POST", url: "/api/auth/login", payload: { phone, password: "wrong-pass1" } })));
    const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { phone, password } });
    expect(r.statusCode).toBe(401);
    await db.execute(sql`update auth_password set locked_until = null, failed_count = 0 where user_id = (select id from app_user where phone = ${phone})`);
    expect((await app.inject({ method: "POST", url: "/api/auth/login", payload: { phone, password } })).statusCode).toBe(200);
  });

  it("并发八次输错精确计数并上锁，锁定到期后重新计数", async () => {
    const phone = PHONE["测试·直管"]!;
    const [user] = await db.select({ id: appUser.id }).from(appUser).where(eq(appUser.phone, phone));
    const credentials = eq(authPassword.userId, user!.id);
    const { version } = await getSetting(db, "login_max_failures");
    const [limit] = await db.insert(setting).values({ key: "login_max_failures", value: 8, version: version + 1 }).returning({ id: setting.id });
    const attempt = () => app.inject({ method: "POST", url: "/api/auth/login", payload: { phone, password: "wrong-pass1" } });
    try {
      const results = await Promise.all(Array.from({ length: 8 }, attempt));
      for (const r of results) {
        expect(r.statusCode).toBe(401);
        expect(r.json().error).toBe("bad_credentials");
      }
      const [locked] = await db.select().from(authPassword).where(credentials);
      expect(locked!.failedCount).toBe(8);
      expect(locked!.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
      await attempt();
      const [stillLocked] = await db.select().from(authPassword).where(credentials);
      expect(stillLocked).toMatchObject({ failedCount: 8, lockedUntil: locked!.lockedUntil });
      await db.update(authPassword).set({ lockedUntil: new Date(Date.now() - 1000) }).where(credentials);
      expect((await attempt()).statusCode).toBe(401);
      const [expired] = await db.select().from(authPassword).where(credentials);
      expect(expired).toMatchObject({ failedCount: 1, lockedUntil: null });
    } finally {
      await db.delete(setting).where(eq(setting.id, limit!.id));
      await db.update(authPassword).set({ failedCount: 0, lockedUntil: null }).where(credentials);
    }
  });

  it("关掉测试账号后，测试账号已登录的会话也立即失效", async () => {
    const s = await as("测试·城市运营");
    expect((await s.call("GET", "/api/me")).statusCode).toBe(200);
    config.allowTestAccounts = false;
    try {
      const r = await s.call("GET", "/api/cities");
      expect(r.statusCode).toBe(401);
      expect(r.json().message).toBe("账号已停用");
    } finally { config.allowTestAccounts = true; }
    expect((await s.call("GET", "/api/me")).statusCode).toBe(200);
  });

  it("改密码后别的设备上的会话作废，当前会话保留", async () => {
    const a = await as("测试·城市运营");
    const b = await as("测试·城市运营");
    const newPw = `N${randomUUID().slice(0, 10)}7`;
    expect((await a.call("POST", "/api/auth/password", { oldPassword: password, newPassword: newPw })).statusCode).toBe(200);
    expect((await a.call("GET", "/api/me")).statusCode).toBe(200);
    expect((await b.call("GET", "/api/me")).statusCode).toBe(401);
    // 改回去，后面的用例还用原密码
    expect((await a.call("POST", "/api/auth/password", { oldPassword: newPw, newPassword: password })).statusCode).toBe(200);
  });

  it("Secure 会话 Cookie 使用 __Host-，可鉴权及注销且接口响应不进缓存", async () => {
    const was = config.secureCookie;
    config.secureCookie = true;
    try {
      const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { phone: PHONE["测试·城市运营"], password } });
      expect(r.statusCode).toBe(200);
      const c = r.cookies.find((x) => x.name === "__Host-fo_session")!;
      expect(c.secure).toBe(true);
      expect(c.httpOnly).toBe(true);
      expect(c.path).toBe("/");
      expect(c.domain).toBeUndefined();
      expect(r.headers["cache-control"]).toBe("no-store");
      expect((await app.inject({ url: "/api/me", cookies: { fo_session: c.value } })).statusCode).toBe(401);
      const cookies = { [c.name]: c.value };
      expect((await app.inject({ url: "/api/me", cookies })).statusCode).toBe(200);
      const logout = await app.inject({ method: "POST", url: "/api/auth/logout", cookies });
      expect(logout.statusCode).toBe(200);
      expect(logout.cookies).toEqual([expect.objectContaining({ name: c.name, secure: true, path: "/", value: "" })]);
      expect(logout.cookies[0]!.domain).toBeUndefined();
      expect((await app.inject({ url: "/api/me", cookies })).statusCode).toBe(401);
    } finally { config.secureCookie = was; }
  });

  it("API 写请求验证 Origin，缺 Origin 时拒绝同站跨源和跨站", async () => {
    const was = config.publicOrigins;
    const origin = "https://app.example.com";
    config.publicOrigins = [origin];
    const loginWith = (headers: Record<string, string>) => app.inject({
      method: "POST", url: "/api/auth/login", headers, payload: { phone: PHONE["测试·城市运营"], password },
    });
    try {
      const bad: Record<string, string>[] = [
        { origin: "https://other.example.com", "sec-fetch-site": "same-site" },
        { "sec-fetch-site": "same-site" },
        { "sec-fetch-site": "cross-site" },
      ];
      for (const headers of bad) {
        const r = await loginWith(headers);
        expect(r.statusCode).toBe(403);
        expect(r.json().error).toBe("bad_origin");
      }
      expect((await loginWith({ origin })).statusCode).toBe(200);
      expect((await loginWith({})).statusCode).toBe(200);
      const s = await as("测试·城市运营");
      const logout = await app.inject({ method: "POST", url: "/api/auth/logout", cookies: { fo_session: s.token }, headers: { origin: "https://other.example.com" } });
      expect(logout.statusCode).toBe(403);
      expect((await s.call("GET", "/api/me")).statusCode).toBe(200);
    } finally { config.publicOrigins = was; }
  });

  it.each(["本人改密", "运营重置"])("%s 与旧密码登录并发 20 轮，撤销所有并发创建的旧会话", async (operation) => {
    const hq = await as("测试·总部管理员");
    const phone = "10000000017";
    let currentPassword = "Start2026";
    const created = await hq.call("POST", "/api/admin/users", { name: "并发验证", phone, password: currentPassword, roles: [{ role: "city_ops", city: "SL" }] });
    expect(created.statusCode).toBe(200);
    const url = `/api/admin/users/${created.json().code}/reset-password`;
    const [user] = await db.select({ id: appUser.id }).from(appUser).where(eq(appUser.phone, phone));
    const oldLogin = () => app.inject({ method: "POST", url: "/api/auth/login", payload: { phone, password: currentPassword } });
    let s = await login(app, phone, currentPassword);
    try {
      for (let i = 0; i < 20; i++) {
        const newPassword = `Race2026n${i}`;
        const change = () => operation === "本人改密"
          ? s.call("POST", "/api/auth/password", { oldPassword: currentPassword, newPassword })
          : hq.call("POST", url, { password: newPassword });
        const changeFirst = i % 2 === 1 ? change() : undefined;
        const [attempt, changed] = await Promise.all([oldLogin(), changeFirst ?? change()]);
        expect(changed.statusCode, changed.body).toBe(200);
        expect([200, 401]).toContain(attempt.statusCode);
        if (attempt.statusCode === 200) {
          const session = attempt.cookies.find((c) => c.name === "fo_session")!;
          expect((await app.inject({ url: "/api/me", cookies: { [session.name]: session.value } })).statusCode).toBe(401);
        } else {
          expect(attempt.json().error).toBe("bad_credentials");
        }
        const active = await db.select({ id: authSession.id }).from(authSession)
          .where(and(eq(authSession.userId, user!.id), isNull(authSession.revokedAt)));
        expect(active).toHaveLength(operation === "本人改密" ? 1 : 0);
        currentPassword = newPassword;
        if (operation === "运营重置") s = await login(app, phone, currentPassword);
      }
      expect((await s.call("GET", "/api/me")).statusCode).toBe(200);
      expect((await login(app, phone, currentPassword)).body.mustChange).toBe(false);
    } finally {
      expect((await hq.call("POST", `/api/admin/users/${created.json().code}/disable`)).statusCode).toBe(200);
      expect((await hq.call("POST", `/api/admin/users/${created.json().code}/delete`)).statusCode).toBe(200);
    }
  });
});

describe("服务端异常日志脱敏", () => {
  it("去掉 SQL 参数、手机号打码", () => {
    const e = new Error(`Failed query: select * from app_user where phone = $1\nparams: 10012345678,abc`);
    const line = safeErrorLine(e);
    expect(line).not.toContain("10012345678");
    expect(line).toContain("params: <省略>");
    expect(safeErrorLine(new Error("号码 10087654321 不对"))).toContain("1**********");
  });
});

describe("开号、首登不强制改密、多身份登录后选", () => {
  let opsCall: Awaited<ReturnType<typeof as>>["call"];
  beforeAll(async () => { opsCall = (await as("测试·城市运营")).call; });

  it("运营给本城销售先建档、后开号；首登直接能用，本人可以自己改密码", async () => {
    const sp = await opsCall("POST", "/api/admin/salespersons", { city: "SL", name: "新销售" });
    expect(sp.statusCode).toBe(200);
    const spCode = sp.json().code as string;
    expect(spCode).toMatch(/^SL-P-\d{3}$/);
    const u = await opsCall("POST", "/api/admin/users", { name: "新销售", phone: "10000000011", password: "Init12345", roles: [{ role: "sales", salesperson: spCode }] });
    expect(u.statusCode).toBe(200);

    const s = await login(app, "10000000011", "Init12345");
    expect(s.body.mustChange).toBe(false);
    expect((await s.call("GET", "/api/cities")).statusCode).toBe(200);
    expect((await s.call("POST", "/api/auth/password", { oldPassword: "Init12345", newPassword: "short" })).statusCode).toBe(400);
    expect((await s.call("POST", "/api/auth/password", { oldPassword: "Init12345", newPassword: "NewPass2026" })).statusCode).toBe(200);
    expect((await s.call("GET", "/api/cities")).statusCode).toBe(200);
  });

  it("校验错误给中文说明和字段；操作日志只读且不下发手机号", async () => {
    const bad = await opsCall("POST", "/api/admin/users", { name: "x", phone: "abc", password: "Init12345", roles: [{ role: "sales", salesperson: "SL-P-001" }] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toBe("手机号要填 11 位数字");
    expect(bad.json().fields.phone).toBe("手机号要填 11 位数字");
    const log = await opsCall("GET", "/api/admin/audit?city=SL");
    expect(log.statusCode).toBe(200);
    expect(log.json().length).toBeGreaterThan(0);
    expect(JSON.stringify(log.json())).not.toContain("10000000011");
  });

  it("运营能开本城运营号，但停用、重置它只有总部能做；不能开总部号，也不能开别的城市", async () => {
    expect((await opsCall("POST", "/api/admin/users", { name: "x", phone: "10000000012", password: "Init12345", roles: [{ role: "hq_admin" }] })).statusCode).toBe(403);
    expect((await opsCall("POST", "/api/admin/users", { name: "x", phone: "10000000012", password: "Init12345", roles: [{ role: "city_ops", city: "BC" }] })).statusCode).toBe(403);
    const made = await opsCall("POST", "/api/admin/users", { name: "新运营", phone: "10000000012", password: "Init12345", roles: [{ role: "city_ops", city: "SL" }] });
    expect(made.statusCode).toBe(200);
    const code = made.json().code as string;
    expect((await opsCall("POST", `/api/admin/users/${code}/reset-password`, { password: "Other12345" })).statusCode).toBe(403);
    expect((await opsCall("POST", `/api/admin/users/${code}/disable`)).statusCode).toBe(403);
    expect((await opsCall("POST", `/api/admin/users/${code}/roles`, { role: "hq_admin" })).statusCode).toBe(403);
    expect((await opsCall("POST", "/api/admin/salespersons", { city: "BC", name: "x" })).statusCode).toBe(403);
  });

  it("总部开一个运营兼销售的账号：同一号码两个身份，登录后选", async () => {
    const hq = await as("测试·总部管理员");
    const sp = (await hq.call("POST", "/api/admin/salespersons", { city: "SL", name: "兼职销售" })).json().code;
    const u = await hq.call("POST", "/api/admin/users", { name: "运营兼销售", phone: "10000000013", password: "Init12345", roles: [{ role: "city_ops", city: "SL" }, { role: "sales", salesperson: sp }] });
    expect(u.statusCode).toBe(200);
    const s = await login(app, "10000000013", "Init12345");
    expect(s.body.roles).toHaveLength(2);
    expect(s.body.activeRoleId).toBeNull();
    await s.call("POST", "/api/auth/password", { oldPassword: "Init12345", newPassword: "NewPass2026" });
    expect((await s.call("GET", "/api/cities")).json().error).toBe("role_required");
    expect((await s.call("GET", "/api/me?cities=1")).json()).not.toHaveProperty("cities");
    const salesRole = s.body.roles.find((r: { role: string }) => r.role === "sales");
    expect((await s.call("POST", "/api/auth/role", { roleId: salesRole.id })).statusCode).toBe(200);
    expect((await s.call("GET", "/api/me")).json().actor.role).toBe("sales");
    // 选了销售身份就不能做运营的事
    expect((await s.call("GET", "/api/admin/salespersons?city=SL")).statusCode).toBe(403);
  });

  it("销售不能开号、不能指派片区", async () => {
    const s = await as("测试·销售甲");
    expect((await s.call("POST", "/api/admin/salespersons", { city: "SL", name: "x" })).statusCode).toBe(403);
    expect((await s.call("POST", "/api/admin/districts/SL-D-999102/owner", { salesperson: "SL-P-001" })).statusCode).toBe(403);
  });

  it("名下还有区县的销售不能停用；停用后已登录的会话立即失效", async () => {
    const hq = await as("测试·总部管理员");
    const rep = await db.select().from(appUser).where(eq(appUser.phone, PHONE["测试·销售甲"]!));
    expect((await hq.call("POST", `/api/admin/users/${rep[0]!.code}/disable`)).json().error).toBe("has_districts");

    const s = await login(app, "10000000011", "NewPass2026");
    const code = (await db.select().from(appUser).where(eq(appUser.phone, "10000000011")))[0]!.code;
    expect((await opsCall("POST", `/api/admin/users/${code}/disable`)).statusCode).toBe(200);
    expect((await s.call("GET", "/api/me")).statusCode).toBe(401);
  });

  it("删除已停用账号：只能删停用的、不能删自己；删后不在名单、手机号可再开号、旧密码登不上、历史留名", async () => {
    const hq = await as("测试·总部管理员");
    const me = (await hq.call("GET", "/api/me")).json();
    const hqCode = (await db.select().from(appUser).where(eq(appUser.phone, PHONE["测试·总部管理员"]!)))[0]!.code;
    expect((await hq.call("POST", `/api/admin/users/${hqCode}/delete`)).json().error).toBe("conflict");
    expect(me.actor.role).toBe("hq_admin");
    const active = (await db.select().from(appUser).where(eq(appUser.phone, PHONE["测试·销售甲"]!)))[0]!;
    expect((await opsCall("POST", `/api/admin/users/${active.code}/delete`)).json().error).toBe("not_disabled");

    const [gone] = await db.select().from(appUser).where(eq(appUser.phone, "10000000011"));
    expect(gone!.status).toBe("停用");
    expect((await (await as("测试·销售甲")).call("POST", `/api/admin/users/${gone!.code}/delete`)).statusCode).toBe(403);
    expect((await opsCall("POST", `/api/admin/users/${gone!.code}/delete`)).statusCode).toBe(200);
    const [after] = await db.select().from(appUser).where(eq(appUser.code, gone!.code));
    expect(after).toMatchObject({ status: "已删除", phone: null, name: gone!.name });
    expect((await opsCall("GET", "/api/admin/users?city=SL")).json().map((u: { code: string }) => u.code)).not.toContain(gone!.code);
    expect((await opsCall("POST", `/api/admin/users/${gone!.code}/delete`)).statusCode).toBe(404);
    expect((await opsCall("POST", `/api/admin/users/${gone!.code}/reset-password`, { password: "Other12345" })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/auth/login", payload: { phone: "10000000011", password: "NewPass2026" } })).statusCode).toBe(401);
    const log = JSON.stringify((await opsCall("GET", "/api/admin/audit?city=SL")).json());
    expect(log).not.toContain("10000000011");
    const sp = (await opsCall("POST", "/api/admin/salespersons", { city: "SL", name: "接替的人" })).json().code;
    expect((await opsCall("POST", "/api/admin/users", { name: "接替的人", phone: "10000000011", password: "Init12345", roles: [{ role: "sales", salesperson: sp }] })).statusCode).toBe(200);
  });
});

describe("城市范围：只放出已上线的城市", () => {
  it("三种身份都只看到示例；未上线的丙城看不到", async () => {
    for (const n of ["测试·总部管理员", "测试·城市运营", "测试·销售甲"]) {
      const s = await as(n);
      expect((await s.call("GET", "/api/cities")).json().map((c: { code: string }) => c.code)).toEqual(["SL"]);
      expect((await s.call("GET", "/api/districts?city=BC")).statusCode).toBe(403);
      expect((await s.call("GET", "/api/me")).json()).not.toHaveProperty("cities");
      expect((await s.call("GET", "/api/me?cities=1")).json().cities).toEqual((await s.call("GET", "/api/cities")).json());
      expect((await s.call("GET", "/api/stores?city=BC&view=map")).statusCode).toBe(403);
    }
  });
  it("须改密的会话不附带城市", async () => {
    const s = await as("测试·城市运营");
    const [user] = await db.select().from(appUser).where(eq(appUser.phone, PHONE["测试·城市运营"]!));
    const where = eq(authPassword.userId, user!.id);
    try {
      await db.update(authPassword).set({ mustChange: true }).where(where);
      const me = await s.call("GET", "/api/me?cities=1");
      expect(me.json().mustChange).toBe(true);
      expect(me.json()).not.toHaveProperty("cities");
    } finally { await db.update(authPassword).set({ mustChange: false }).where(where); }
  });
  it("区县带区界和当前负责人", async () => {
    const s = await as("测试·销售甲");
    const ds = (await s.call("GET", "/api/districts?city=SL")).json();
    expect(ds).toHaveLength(7);
    expect(ds.find((d: { name: string }) => d.name === "示例东区").owner.name).toBe("销售甲");
    expect(ds.find((d: { name: string }) => d.name === "示例西区").owner.name).toBe("总部直管");
    expect(ds[0].boundary[0].length).toBeGreaterThan(4);
  });
});

describe("门店、拜访记录、联系方式", () => {
  let east: { id: number; code: string }, west: { id: number; code: string };
  beforeAll(async () => {
    east = await storeIn("示例东区");
    west = await storeIn("示例西区");
    await addCheckin(east.id, "总部直管", { contact: "交接前别人记的", need: ["试用装"] });
    await addCheckin(west.id, "销售甲", { contact: "销售甲当年记的", need: ["报价"] });
    await addCheckin(west.id, "总部直管", { contact: "接手人记的", need: ["报价"] });
  });

  it("销售看本城全部门店，但只有自己片区的能打卡", async () => {
    const s = await as("测试·销售甲");
    const list = (await s.call("GET", "/api/stores?city=SL")).json();
    expect(list).toHaveLength(1400);
    const map = await s.call("GET", "/api/stores?city=SL&view=map");
    expect(map.headers["cache-control"]).toBe("no-store");
    const rows: Record<string, unknown>[] = list;
    expect(map.json()).toEqual(rows.filter((r) => r.lng != null && r.lat != null)
      .map(({ address, bizType, canCheckin, ...point }) => point));
    const can = list.filter((x: { canCheckin: boolean }) => x.canCheckin).length;
    expect(can).toBe(3 * 200); // 销售甲的三个区
  });

  it("自己片区的店：交接前别人跑的也能看，联系方式能看", async () => {
    const s = await as("测试·销售甲");
    const d = (await s.call("GET", `/api/stores/${east.code}`)).json();
    expect(d.canCheckin).toBe(true);
    expect(d.canViewContact).toBe(true);
    expect(d.visits.map((v: { answers: { contact?: string } }) => v.answers.contact)).toEqual(["交接前别人记的"]);
  });

  it("从未交出该片区时，即使有本人历史记录也不会返回", async () => {
    const s = await as("测试·销售甲");
    const d = (await s.call("GET", `/api/stores/${west.code}`)).json();
    expect(d.canCheckin).toBe(false);
    expect(d.canViewContact).toBe(false);
    expect(d.visits).toEqual([]);
  });

  it("运营看本城全部拜访记录和联系方式", async () => {
    const s = await as("测试·城市运营");
    const d = (await s.call("GET", `/api/stores/${west.code}`)).json();
    expect(d.visits).toHaveLength(2);
    expect(d.visits.every((v: { answers: { contact?: string } }) => v.answers.contact)).toBe(true);
    expect(d.canCheckin).toBe(false); // 运营不跑店
  });

  it("片区交接后，原负责人看不到接手人之后跑的", async () => {
    // 示例西区此刻转给销售甲，再转回：销售甲在城西期间能看全部；转走后又只剩自己跑的
    const [d] = await db.select().from(district).where(eq(district.name, "示例西区"));
    const [rep] = await db.select().from(salesperson).where(eq(salesperson.name, "销售甲"));
    const [cur] = await db.select().from(districtOwner).where(eq(districtOwner.districtId, d!.id));
    const t = new Date();
    await db.update(districtOwner).set({ validTo: t }).where(eq(districtOwner.id, cur!.id));
    const [row] = await db.insert(districtOwner).values({ districtId: d!.id, salespersonId: rep!.id, validFrom: t }).returning();
    const s = await as("测试·销售甲");
    expect((await s.call("GET", `/api/stores/${west.code}`)).json().visits).toHaveLength(2);

    const back = new Date();
    await db.update(districtOwner).set({ validTo: back }).where(eq(districtOwner.id, row!.id));
    await db.insert(districtOwner).values({ districtId: d!.id, salespersonId: cur!.salespersonId, validFrom: back });
    const after = (await s.call("GET", `/api/stores/${west.code}`)).json();
    expect(after.visits).toHaveLength(1);
    expect(after.visits[0].answers.contact).toBeUndefined();
  });
});

describe("操作日志：只记改动", () => {
  it("开号、停用都留了日志；查看不记", async () => {
    const r = await db.execute<{ table_name: string; action: string }>(sql`select table_name, action from audit_log`);
    const kinds = new Set(r.rows.map((x) => `${x.table_name}:${x.action}`));
    expect(kinds.has("app_user:insert")).toBe(true);
    expect(kinds.has("app_user:update")).toBe(true);
    expect([...kinds].some((k) => k.startsWith("store:"))).toBe(false);
  });
});
