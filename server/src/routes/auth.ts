import { and, eq, isNull, ne, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { openRoles } from "../access/actor.ts";
import { audit } from "../access/audit.ts";
import { HttpError } from "../app.ts";
import { hashPassword, passwordProblem, verifyPassword } from "../auth/password.ts";
import { createSession, revokeSessionToken, sessionCookieName } from "../auth/session.ts";
import { config } from "../config.ts";
import type { Db } from "../db/client.ts";
import { appUser, authPassword, authSession } from "../db/schema/index.ts";
import { ROLE_LABEL, type Role } from "../domain/enums.ts";
import { visibleCities } from "./geo.ts";
import { getSetting } from "../domain/settings.ts";

const Login = z.object({ phone: z.string().regex(/^1[0-9]{10}$/, "手机号是 11 位"), password: z.string().min(1).max(64), pendingAccount: z.string().min(1).max(64).optional() });
const ChangePw = z.object({ oldPassword: z.string().min(1).max(64), newPassword: z.string() });
const PickRole = z.object({ roleId: z.number().int() });

// 号码不存在、停用、密码不对、输错太多被暂时锁住，都回这同一句（锁住时单独回 423 会暴露“这是在职员工的号”）
const WRONG = () => new HttpError(401, "bad_credentials", "手机号或密码不对；连续输错会暂时锁定，可稍后再试或找运营重置密码");

/** 号码不存在 / 停用 / 测试号时也算一遍同样成本的哈希，不让响应时间暴露“这个号有没有账号” */
const dummyHash = "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

const roleView = (r: Awaited<ReturnType<typeof openRoles>>[number]) => ({
  id: r.id, role: r.role, label: ROLE_LABEL[r.role as Role], city: r.cityName, salesperson: r.salespersonName,
});

/** 手机号 + 密码登录：运营设初始密码、首登强制改、连续输错暂时锁定、登录保持 session_days 天 */
export const authRoutes = (db: Db) => async (app: FastifyInstance) => {
  app.get("/api/time", async () => ({ serverTime: new Date().toISOString() })); // 前端算手机时钟偏差

  app.post("/api/auth/login", async (req, reply) => {
    const body = Login.parse(req.body);
    const result = await db.transaction(async (transaction) => {
      const t = transaction as unknown as Db;
      const [u] = await t.select().from(appUser).where(eq(appUser.phone, body.phone));
      const [pw] = u && u.status === "在职" && !(u.isTest && !config.allowTestAccounts)
        ? await t.select().from(authPassword).where(eq(authPassword.userId, u.id)).for("update") : [];
      const locked = pw?.lockedUntil && pw.lockedUntil > new Date();
      // 无有效凭证和锁定期间都做一次等成本哈希。
      const valid = await verifyPassword(body.password, pw?.passwordHash ?? dummyHash);
      if (!u || !pw || locked) return null;
      if (!valid) {
        const { value: max } = await getSetting(t, "login_max_failures");
        const { value: lockMin } = await getSetting(t, "login_lock_minutes");
        // 到期后开始一轮新的计数，达到阈值的那次同时写入锁定时间。
        const failed = pw.lockedUntil ? sql`1` : sql`${authPassword.failedCount} + 1`;
        await t.update(authPassword).set({ failedCount: failed,
          lockedUntil: sql`case when ${failed} >= ${max} then clock_timestamp() + make_interval(mins => ${lockMin}) else null end`,
        }).where(eq(authPassword.userId, u.id));
        return null;
      }
      if (body.pendingAccount && body.pendingAccount !== u.code)
        throw new HttpError(409, "pending_account", "请登录原账号，上传后再换账号");
      await t.update(authPassword).set({ failedCount: 0, lockedUntil: null }).where(eq(authPassword.userId, u.id));
      await revokeSessionToken(t, req.cookies[sessionCookieName()]);
      const { token, session, maxAge } = await createSession(t, u.id, req.headers["user-agent"]);
      const roles = await openRoles(t, u.id);
      const activeRoleId = roles.length === 1 ? roles[0]!.id : null;
      if (activeRoleId !== null) await t.update(authSession).set({ activeRoleId }).where(eq(authSession.id, session.id));
      return { token, maxAge, mustChange: pw.mustChange, roles: roles.map(roleView), activeRoleId };
    });
    if (!result) throw WRONG();
    const { token, maxAge, ...bodyView } = result;
    reply.setCookie(sessionCookieName(), token, { path: "/", httpOnly: true, sameSite: "lax", secure: config.secureCookie, maxAge });
    return bodyView;
  });

  app.post("/api/auth/logout", async (req, reply) => {
    await db.update(authSession).set({ revokedAt: new Date() }).where(eq(authSession.id, req.session!.id));
    reply.clearCookie(sessionCookieName(), { path: "/", secure: config.secureCookie, httpOnly: true, sameSite: "lax" });
    return { ok: true };
  });

  app.post("/api/auth/password", async (req) => {
    const body = ChangePw.parse(req.body);
    const userId = req.session!.userId;
    await db.transaction(async (tx) => {
      const [pw] = await tx.select().from(authPassword).where(eq(authPassword.userId, userId)).for("update");
      if (!pw || !(await verifyPassword(body.oldPassword, pw.passwordHash))) throw new HttpError(400, "bad_old_password", "原密码不对");
      const problem = passwordProblem(body.newPassword);
      if (problem) throw new HttpError(400, "weak_password", problem);
      if (body.newPassword === body.oldPassword) throw new HttpError(400, "weak_password", "新密码不能和原密码一样");
      await tx.update(authPassword).set({ passwordHash: await hashPassword(body.newPassword), mustChange: false, failedCount: 0, lockedUntil: null, setBy: userId, setAt: new Date() })
        .where(eq(authPassword.userId, userId));
      await audit(tx as unknown as Db, req.actor, { table: "auth_password", rowId: userId, action: "update", note: "本人改密码" });
      // 改了密码，别的设备上的旧会话一律作废（只留当前这个）
      await tx.update(authSession).set({ revokedAt: new Date() })
        .where(and(eq(authSession.userId, userId), isNull(authSession.revokedAt), ne(authSession.id, req.session!.id)));
    });
    return { ok: true };
  });

  app.post("/api/auth/role", async (req) => {
    const { roleId } = PickRole.parse(req.body);
    const roles = await openRoles(db, req.session!.userId);
    if (!roles.some((r) => r.id === roleId)) throw new HttpError(403, "forbidden", "没有这个身份");
    await db.update(authSession).set({ activeRoleId: roleId })
      .where(and(eq(authSession.id, req.session!.id), eq(authSession.userId, req.session!.userId)));
    return { ok: true, activeRoleId: roleId };
  });

  app.get("/api/me", async (req) => {
    const s = req.session!;
    // 只在初始化时附带城市。未选身份或须先改密时不能提前放出城市。
    const init = z.object({ cities: z.string().optional() }).parse(req.query).cities === "1";
    const [[u], roles, cities] = await Promise.all([
      db.select().from(appUser).where(eq(appUser.id, s.userId)),
      openRoles(db, s.userId),
      init && req.actor && !req.mustChange ? visibleCities(db, req.actor.cityIds) : undefined,
    ]);
    return {
      ...(cities ? { cities } : {}),
      user: { code: u!.code, name: u!.name, phone: u!.phone },
      mustChange: req.mustChange,
      roles: roles.map(roleView),
      activeRoleId: req.actor ? s.activeRoleId : null,
      actor: req.actor && { role: req.actor.role, cityIds: req.actor.cityIds, ownDistrictIds: req.actor.ownDistrictIds },
    };
  });
};
