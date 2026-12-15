import { and, desc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { openAt, openRoles } from "../access/actor.ts";
import { audit, auditPayload, maskAuditText } from "../access/audit.ts";
import { type Actor, canDoOps, canGrantRoles, canManageAccount } from "../access/policy.ts";
import { actorOf, deny, HttpError, notFound } from "../app.ts";
import { hashPassword, passwordProblem } from "../auth/password.ts";
import { revokeUserSessions } from "../auth/session.ts";
import type { Db } from "../db/client.ts";
import { appUser, auditLog, authPassword, city, district, districtOwner, salesperson, setting, userRole } from "../db/schema/index.ts";
import type { Role } from "../domain/enums.ts";
import { nextCode } from "../domain/codes.ts";
import { DEFAULT_SETTINGS, QUOTA_MAX, type SettingKey } from "../domain/settings.ts";
import { cityByCode } from "./geo.ts";

const RoleSpec = z.object({
  role: z.enum(["sales", "city_ops", "hq_admin"]),
  city: z.string().optional(), // 城市编号，如 SL；总部管理员不填
  salesperson: z.string().optional(), // 销售档案编号，如 SL-P-001；销售身份必填
});
type RoleSpec = z.infer<typeof RoleSpec>;

const tx = <T>(db: Db, f: (t: Db) => Promise<T>) => db.transaction((t) => f(t as unknown as Db));

/** 把 {role, city, salesperson} 解析成库里的 id，并检查形状 */
async function resolveRole(db: Db, r: RoleSpec) {
  if (r.role === "hq_admin") return { role: r.role as Role, cityId: null, salespersonId: null };
  if (r.role === "city_ops") {
    if (!r.city) throw new HttpError(400, "bad_request", "城市运营要指定城市");
    return { role: r.role as Role, cityId: (await cityByCode(db, r.city)).id, salespersonId: null };
  }
  if (!r.salesperson) throw new HttpError(400, "bad_request", "销售身份要挂一份销售档案");
  const [sp] = await db.select().from(salesperson).where(eq(salesperson.code, r.salesperson));
  if (!sp) throw notFound("没有这份销售档案");
  if (sp.status !== "在职") throw new HttpError(409, "conflict", "这位销售已离职");
  return { role: r.role as Role, cityId: sp.cityId, salespersonId: sp.id };
}

async function userByCode(db: Db, code: string) {
  const [u] = await db.select().from(appUser).where(eq(appUser.code, code));
  if (!u || u.status === "已删除") throw notFound("没有这个账号");
  return u;
}

async function assertManage(db: Db, a: Actor, userId: number, extra: { role: Role; cityId: number | null }[] = []) {
  const current = (await openRoles(db, userId)).map((r) => ({ role: r.role as Role, cityId: r.cityId }));
  if (!canManageAccount(a, [...current, ...extra])) throw deny("只能管本城销售的账号");
}

/**
 * 账号与销售档案：先建档、后开号；一个手机号一个账号，可挂多个身份；
 * 运营只能管本城销售，总部管所有人；改动都记操作日志。
 */
export const adminRoutes = (db: Db) => async (app: FastifyInstance) => {
  // 新建销售档案（先建档，没开号的不能登录、打卡）
  app.post("/api/admin/salespersons", async (req) => {
    const body = z.object({ city: z.string(), name: z.string().min(1).max(20), color: z.string().optional(), avatarChar: z.string().max(2).optional() }).parse(req.body);
    const a = actorOf(req);
    const c = await cityByCode(db, body.city);
    if (!canManageAccount(a, [{ role: "sales", cityId: c.id }])) throw deny("只能给本城建销售档案");
    return tx(db, async (t) => {
      const code = await nextCode(t, "salesperson", c.code);
      const [sp] = await t.insert(salesperson).values({ code, cityId: c.id, name: body.name, color: body.color, avatarChar: body.avatarChar, createdBy: a.userId }).returning();
      await audit(t, a, { table: "salesperson", rowId: sp!.id, action: "insert", after: sp });
      return { code };
    });
  });

  // 开号：新账号 + 初始密码（首登强制改）+ 身份
  app.post("/api/admin/users", async (req) => {
    const body = z.object({
      name: z.string().min(1).max(20), phone: z.string().regex(/^1[0-9]{10}$/), password: z.string(),
      roles: z.array(RoleSpec).min(1),
    }).parse(req.body);
    const a = actorOf(req);
    const problem = passwordProblem(body.password);
    if (problem) throw new HttpError(400, "weak_password", problem);
    const roles = await Promise.all(body.roles.map((r) => resolveRole(db, r)));
    if (!canGrantRoles(a, roles)) throw deny("只能给本城的销售和运营开号");
    const [dup] = await db.select({ id: appUser.id }).from(appUser).where(eq(appUser.phone, body.phone));
    if (dup) throw new HttpError(409, "phone_taken", "这个手机号已有账号，请给它加身份");
    return tx(db, async (t) => {
      const code = await nextCode(t, "user");
      const [u] = await t.insert(appUser).values({ code, name: body.name, phone: body.phone, createdBy: a.userId }).returning();
      await t.insert(authPassword).values({ userId: u!.id, passwordHash: await hashPassword(body.password), mustChange: false, setBy: a.userId });
      for (const r of roles) await t.insert(userRole).values({ userId: u!.id, ...r, createdBy: a.userId });
      await audit(t, a, { table: "app_user", rowId: u!.id, action: "insert", after: { code, name: body.name, roles } });
      return { code };
    });
  });

  // 给已有账号加身份（运营兼销售：同一号码、登录后选身份）
  app.post("/api/admin/users/:code/roles", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const r = await resolveRole(db, RoleSpec.parse(req.body));
    const a = actorOf(req);
    const u = await userByCode(db, code);
    if (u.status === "停用") throw new HttpError(409, "conflict", "账号已停用");
    // 运营能给本城账号加销售或运营身份，前提是这个账号现有的身份也都在本城
    const current = (await openRoles(db, u.id)).map((x) => ({ role: x.role as Role, cityId: x.cityId }));
    if (!canGrantRoles(a, [r]) || (current.length && !canGrantRoles(a, current))) throw deny("只能给本城的账号加本城的销售或运营身份");
    return tx(db, async (t) => {
      const [row] = await t.insert(userRole).values({ userId: u.id, ...r, createdBy: a.userId }).returning();
      await audit(t, a, { table: "user_role", rowId: row!.id, action: "insert", after: row });
      return { roleId: row!.id };
    });
  });

  // 忘记密码：运营重置；重置后首登强制改、解除锁定、踢掉已登录的设备
  app.post("/api/admin/users/:code/reset-password", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const { password } = z.object({ password: z.string() }).parse(req.body);
    const a = actorOf(req);
    const u = await userByCode(db, code);
    await assertManage(db, a, u.id);
    const problem = passwordProblem(password);
    if (problem) throw new HttpError(400, "weak_password", problem);
    const passwordHash = await hashPassword(password);
    await tx(db, async (t) => {
      // upsert 持有凭证行锁到撤销会话完成，与登录串行。
      await t.insert(authPassword).values({ userId: u.id, passwordHash, mustChange: false, setBy: a.userId })
        .onConflictDoUpdate({ target: authPassword.userId, set: { passwordHash, mustChange: false, failedCount: 0, lockedUntil: null, setBy: a.userId, setAt: new Date() } });
      await revokeUserSessions(t, u.id);
      await audit(t, a, { table: "auth_password", rowId: u.id, action: "update", note: "运营重置密码" });
    });
    return { ok: true };
  });

  // 停用账号：立即不能登录，历史照常显示；名下还有区县的要先交接
  app.post("/api/admin/users/:code/disable", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const a = actorOf(req);
    const u = await userByCode(db, code);
    await assertManage(db, a, u.id);
    if (u.status === "停用") return { ok: true };
    const spIds = (await openRoles(db, u.id)).map((r) => r.salespersonId).filter((x): x is number => !!x);
    if (spIds.length) {
      const owned = await db.select({ id: districtOwner.id }).from(districtOwner)
        .where(and(inArray(districtOwner.salespersonId, spIds), openAt(districtOwner.validFrom, districtOwner.validTo)));
      if (owned.length) throw new HttpError(409, "has_districts", "他名下还有区县，先交接出去再停用");
    }
    await tx(db, async (t) => {
      await t.update(appUser).set({ status: "停用", disabledAt: new Date() }).where(eq(appUser.id, u.id));
      await revokeUserSessions(t, u.id);
      await audit(t, a, { table: "app_user", rowId: u.id, action: "update", before: { status: u.status }, after: { status: "停用" } });
    });
    return { ok: true };
  });

  // 删除已停用的账号：名单里不再出现，手机号清空、可以再给别人开号，密码作废、身份关掉；
  // 打卡、录音、日报等历史照常保留，显示原姓名。只能删已停用的，删了不能恢复；不能删自己
  app.post("/api/admin/users/:code/delete", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const a = actorOf(req);
    const u = await userByCode(db, code);
    if (u.id === a.userId) throw new HttpError(409, "conflict", "不能删除自己的账号");
    await assertManage(db, a, u.id);
    if (u.status !== "停用") throw new HttpError(409, "not_disabled", "先停用这个账号，才能删除");
    const now = new Date();
    await tx(db, async (t) => {
      const [cur] = await t.select({ status: appUser.status }).from(appUser).where(eq(appUser.id, u.id)).for("update");
      if (cur?.status !== "停用") throw new HttpError(409, "not_disabled", "先停用这个账号，才能删除");
      await t.update(appUser).set({ status: "已删除", phone: null, deletedAt: now }).where(eq(appUser.id, u.id));
      await t.update(userRole).set({ validTo: now }).where(and(eq(userRole.userId, u.id), openAt(userRole.validFrom, userRole.validTo)));
      await t.delete(authPassword).where(eq(authPassword.userId, u.id));
      await revokeUserSessions(t, u.id);
      await audit(t, a, { table: "app_user", rowId: u.id, action: "delete", before: { status: "停用" }, after: { status: "已删除" }, note: "删除已停用账号" });
    });
    return { ok: true };
  });

  // 初次指派片区（区县此刻没有负责人时）。改负责人走交接
  app.post("/api/admin/districts/:code/owner", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const body = z.object({ salesperson: z.string() }).parse(req.body);
    const a = actorOf(req);
    const [d] = await db.select().from(district).where(eq(district.code, code));
    if (!d) throw notFound("没有这个区县");
    if (!canDoOps(a, "district.assign", d.cityId)) throw deny("只能指派本城的区县");
    const [sp] = await db.select().from(salesperson).where(eq(salesperson.code, body.salesperson));
    if (!sp || sp.cityId !== d.cityId) throw new HttpError(400, "bad_request", "销售档案不在这座城市");
    const [cur] = await db.select().from(districtOwner).where(and(eq(districtOwner.districtId, d.id), openAt(districtOwner.validFrom, districtOwner.validTo)));
    if (cur) throw new HttpError(409, "has_owner", "这个区县已有负责人，改负责人请走交接");
    return tx(db, async (t) => {
      const [row] = await t.insert(districtOwner).values({ districtId: d.id, salespersonId: sp.id, validFrom: new Date(), createdBy: a.userId }).returning();
      await audit(t, a, { table: "district_owner", rowId: row!.id, action: "insert", after: row });
      return { ok: true };
    });
  });

  // 操作日志按事件目标城市查看，未识别的城市仅总部可看。
  app.get("/api/admin/audit", async (req) => {
    const q = z.object({ city: z.string(), limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(req.query);
    const a = actorOf(req);
    const c = await cityByCode(db, q.city);
    if (!canDoOps(a, "district.assign", c.id)) throw deny();
    const scope = eq(auditLog.cityId, c.id);
    const rows = await db.select({ l: auditLog, name: appUser.name }).from(auditLog)
      .leftJoin(appUser, eq(appUser.id, auditLog.actorUserId))
      .where(a.role === "hq_admin" ? or(scope, isNull(auditLog.cityId)) : scope)
      .orderBy(desc(auditLog.id)).limit(q.limit);
    return rows.map(({ l, name }) => ({
      id: l.id, at: l.at, actor: maskAuditText(name ?? "系统"), table: l.tableName, rowId: maskAuditText(l.rowId),
      cityId: l.cityId, action: l.action, note: l.note ? maskAuditText(l.note) : null,
      before: auditPayload(l.tableName, l.before), after: auditPayload(l.tableName, l.after),
    }));
  });

  // 账号列表（管理界面·账号管理）：这座城市的销售和运营账号；总部管理员还看得到总部账号
  app.get("/api/admin/users", async (req) => {
    const q = z.object({ city: z.string() }).parse(req.query);
    const a = actorOf(req);
    const c = await cityByCode(db, q.city);
    if (!canDoOps(a, "district.assign", c.id)) throw deny();
    const hit = await db.select({ u: userRole.userId }).from(userRole)
      .where(and(openAt(userRole.validFrom, userRole.validTo), a.role === "hq_admin" ? or(eq(userRole.cityId, c.id), eq(userRole.role, "hq_admin")) : eq(userRole.cityId, c.id)));
    const ids = [...new Set(hit.map((x) => x.u))];
    if (!ids.length) return [];
    const users = await db.select({ id: appUser.id, code: appUser.code, name: appUser.name, phone: appUser.phone, status: appUser.status, isTest: appUser.isTest,
      mustChange: authPassword.mustChange, lockedUntil: authPassword.lockedUntil }).from(appUser)
      .leftJoin(authPassword, eq(authPassword.userId, appUser.id)).where(inArray(appUser.id, ids)).orderBy(appUser.code);
    const roles = await db.select({ userId: userRole.userId, role: userRole.role, cityId: userRole.cityId, cityName: city.name, sp: salesperson.code, spName: salesperson.name })
      .from(userRole).leftJoin(city, eq(city.id, userRole.cityId)).leftJoin(salesperson, eq(salesperson.id, userRole.salespersonId))
      .where(and(inArray(userRole.userId, ids), openAt(userRole.validFrom, userRole.validTo)));
    const now = new Date();
    return users.map((u) => {
      const rs = roles.filter((r) => r.userId === u.id);
      return {
        code: u.code, name: u.name, phone: u.phone, status: u.status, isTest: u.isTest, mustChange: !!u.mustChange,
        locked: !!u.lockedUntil && u.lockedUntil > now,
        lockedUntil: u.lockedUntil && u.lockedUntil > now ? u.lockedUntil.toISOString() : null,
        roles: rs.map((r) => ({ role: r.role, city: r.cityName, salesperson: r.sp, spName: r.spName })),
        canManage: canManageAccount(a, rs.map((r) => ({ role: r.role as Role, cityId: r.cityId }))),
        canAddRole: canGrantRoles(a, rs.map((r) => ({ role: r.role as Role, cityId: r.cityId }))),
      };
    });
  });

  // 阈值与规则：都能看，只有总部管理员能改；改一次加一个版本，旧版本留着
  app.get("/api/admin/settings", async (req) => {
    const a = actorOf(req);
    if (a.role === "sales") throw deny();
    const rows = await db.select({ key: setting.key, version: setting.version, value: setting.value, note: setting.note, validFrom: setting.validFrom, by: appUser.name })
      .from(setting).leftJoin(appUser, eq(appUser.id, setting.setBy)).orderBy(setting.key, desc(setting.version));
    const now = new Date();
    return {
      canEdit: a.role === "hq_admin",
      items: Object.entries(DEFAULT_SETTINGS).map(([key, d]) => {
        const h = rows.filter((r) => r.key === key);
        const cur = h.find((r) => r.validFrom <= now);
        return {
          key, note: d.note, default: d.value, value: cur?.value ?? d.value, version: cur?.version ?? 0,
          history: h.slice(0, 8).map((r) => ({ version: r.version, value: r.value, note: r.note === d.note ? null : r.note, at: r.validFrom, by: r.by })),
        };
      }),
    };
  });

  app.post("/api/admin/settings/:key", async (req) => {
    const { key } = z.object({ key: z.string() }).parse(req.params);
    const body = z.object({ value: z.unknown(), note: z.string().max(200).optional() }).parse(req.body);
    const a = actorOf(req);
    if (a.role !== "hq_admin") throw deny("阈值与规则只有总部管理员能改");
    if (!(key in DEFAULT_SETTINGS)) throw notFound("没有这项设置");
    const problem = settingProblem(key as SettingKey, body.value);
    if (problem) throw new HttpError(400, "bad_value", problem);
    return tx(db, async (t) => {
      const [last] = await t.select().from(setting).where(eq(setting.key, key)).orderBy(desc(setting.version)).limit(1);
      const before = last?.value ?? DEFAULT_SETTINGS[key as SettingKey].value;
      if (JSON.stringify(before) === JSON.stringify(body.value)) throw new HttpError(400, "unchanged", "和当前值一样，不用存新版本");
      const version = (last?.version ?? 0) + 1;
      const [row] = await t.insert(setting).values({ key, version, value: body.value, note: body.note?.trim() || null, setBy: a.userId }).returning();
      await audit(t, a, { table: "setting", rowId: row!.id, action: "insert", before: { version: last?.version ?? 0, value: before }, after: { version, value: body.value }, note: body.note });
      return { version };
    });
  });

  app.get("/api/admin/salespersons", async (req) => {
    const q = z.object({ city: z.string() }).parse(req.query);
    const c = await cityByCode(db, q.city);
    if (!canDoOps(actorOf(req), "district.assign", c.id)) throw deny();
    const sps = await db.select().from(salesperson).where(and(eq(salesperson.cityId, c.id), ne(salesperson.status, "已删除")));
    const opened = new Set((await db.select({ sp: userRole.salespersonId }).from(userRole)
      .where(and(inArray(userRole.salespersonId, sps.map((s) => s.id).concat(-1)), openAt(userRole.validFrom, userRole.validTo)))).map((r) => r.sp));
    return sps.map((s) => ({ code: s.code, name: s.name, color: s.color, avatarChar: s.avatarChar, status: s.status, hasAccount: opened.has(s.id) }));
  });

  // —— 销售档案维护：改显示信息、离职 / 恢复在职、删掉没用过的档案。运营管本城，总部管所有城 ——
  async function spForManage(a: Actor, code: string) {
    const [sp] = await db.select().from(salesperson).where(eq(salesperson.code, code));
    if (!sp || sp.status === "已删除") throw notFound("没有这份销售档案");
    if (!canManageAccount(a, [{ role: "sales", cityId: sp.cityId }])) throw deny("只能管本城的销售档案");
    return sp;
  }

  // 改姓名、颜色、头像字；历史记录按档案显示，跟着变
  app.put("/api/admin/salespersons/:code", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const body = z.object({
      name: z.string().trim().min(1).max(20).optional(),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "颜色要填 #RRGGBB").nullable().optional(),
      avatarChar: z.string().trim().max(2).nullable().optional(),
    }).parse(req.body);
    const a = actorOf(req);
    const sp = await spForManage(a, code);
    const set = { ...body, ...(body.avatarChar === "" ? { avatarChar: null } : {}) };
    if (!Object.keys(set).length) throw new HttpError(400, "bad_request", "没有要改的");
    return tx(db, async (t) => {
      await t.update(salesperson).set(set).where(eq(salesperson.id, sp.id));
      await audit(t, a, { table: "salesperson", rowId: sp.id, action: "update",
        before: Object.fromEntries(Object.keys(set).map((k) => [k, sp[k as keyof typeof sp]])), after: set });
      return { ok: true };
    });
  });

  // 离职：名下区县要先交接出去；挂在这份档案上的销售身份一起关掉，账号没有别的身份就一起停用
  app.post("/api/admin/salespersons/:code/leave", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const a = actorOf(req);
    const sp = await spForManage(a, code);
    if (sp.status !== "在职") throw new HttpError(409, "conflict", "这份档案已经是离职");
    const owned = await db.select({ id: districtOwner.id }).from(districtOwner)
      .where(and(eq(districtOwner.salespersonId, sp.id), openAt(districtOwner.validFrom, districtOwner.validTo)));
    if (owned.length) throw new HttpError(409, "has_districts", "名下还有区县，先交接出去再标离职");
    const now = new Date();
    return tx(db, async (t) => {
      await t.update(salesperson).set({ status: "离职", leftAt: now }).where(eq(salesperson.id, sp.id));
      await audit(t, a, { table: "salesperson", rowId: sp.id, action: "update", before: { status: sp.status }, after: { status: "离职" } });
      const held = await t.select().from(userRole).where(and(eq(userRole.salespersonId, sp.id), openAt(userRole.validFrom, userRole.validTo)));
      let disabled = 0;
      for (const r of held) {
        // 同一时刻关身份、停账号，恢复在职时靠这个时刻找回来
        await t.update(userRole).set({ validTo: now }).where(eq(userRole.id, r.id));
        await audit(t, a, { table: "user_role", rowId: r.id, action: "update", before: { validTo: null }, after: { validTo: now }, note: "销售档案离职" });
        if (!(await openRoles(t, r.userId)).length) {
          await t.update(appUser).set({ status: "停用", disabledAt: now }).where(and(eq(appUser.id, r.userId), eq(appUser.status, "在职")));
          await audit(t, a, { table: "app_user", rowId: r.userId, cityId: sp.cityId, action: "update", before: { status: "在职" }, after: { status: "停用" }, note: "销售档案离职" });
          disabled++;
        }
        await revokeUserSessions(t, r.userId);
      }
      return { ok: true, closedRoles: held.length, disabledAccounts: disabled };
    });
  });

  // 恢复在职：离职时一起关掉的销售身份和停用的账号原样找回（密码不变）；之后另开的不动
  app.post("/api/admin/salespersons/:code/rejoin", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const a = actorOf(req);
    const sp = await spForManage(a, code);
    if (sp.status !== "离职") throw new HttpError(409, "conflict", "这份档案在职");
    const left = sp.leftAt;
    return tx(db, async (t) => {
      await t.update(salesperson).set({ status: "在职", leftAt: null }).where(eq(salesperson.id, sp.id));
      await audit(t, a, { table: "salesperson", rowId: sp.id, action: "update", before: { status: "离职" }, after: { status: "在职" } });
      let restored = 0;
      if (left) {
        const closed = (await t.select().from(userRole).where(eq(userRole.salespersonId, sp.id))).filter((r) => r.validTo?.getTime() === left.getTime());
        for (const r of closed) {
          const [u] = await t.select().from(appUser).where(eq(appUser.id, r.userId));
          if (!u) continue;
          if (u.status === "停用" && u.disabledAt?.getTime() !== left.getTime()) continue; // 之后因为别的原因停用的，不替人恢复
          const [row] = await t.insert(userRole).values({ userId: r.userId, role: "sales", cityId: r.cityId, salespersonId: sp.id, createdBy: a.userId }).returning();
          await audit(t, a, { table: "user_role", rowId: row!.id, action: "insert", after: row, note: "销售档案恢复在职" });
          if (u.status === "停用") {
            await t.update(appUser).set({ status: "在职", disabledAt: null }).where(eq(appUser.id, u.id));
            await audit(t, a, { table: "app_user", rowId: u.id, cityId: sp.cityId, action: "update", before: { status: "停用" }, after: { status: "在职" }, note: "销售档案恢复在职" });
          }
          restored++;
        }
      }
      return { ok: true, restoredAccounts: restored };
    });
  });

  // 删档案：建错、没用过的（没开过号、没挂过片区、库里没有任何记录引用它）直接删掉；
  // 用过的只能删离职的：标成“已删除”，名单、片区页、选择框里不再出现，不能恢复，
  // 打卡、录音、日报、交接等历史照常保留并显示原姓名
  app.delete("/api/admin/salespersons/:code", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const a = actorOf(req);
    const sp = await spForManage(a, code);
    const USED = () => new HttpError(409, "in_use", "这份档案已经用过（开过号、挂过片区或有记录），先标离职再删除");
    const retire = async () => {
      if (sp.status !== "离职") throw USED();
      await tx(db, async (t) => {
        const [cur] = await t.select({ status: salesperson.status }).from(salesperson).where(eq(salesperson.id, sp.id)).for("update");
        if (cur?.status !== "离职") throw USED();
        const now = new Date();
        await t.update(salesperson).set({ status: "已删除", deletedAt: now }).where(eq(salesperson.id, sp.id));
        await t.update(userRole).set({ validTo: now }).where(and(eq(userRole.salespersonId, sp.id), openAt(userRole.validFrom, userRole.validTo)));
        await audit(t, a, { table: "salesperson", rowId: sp.id, cityId: sp.cityId, action: "delete", before: { status: "离职" }, after: { status: "已删除" }, note: "删除离职档案（保留历史）" });
      });
      return { ok: true, kept: true };
    };
    const [r] = await db.select({ id: userRole.id }).from(userRole).where(eq(userRole.salespersonId, sp.id)).limit(1);
    const [d] = await db.select({ id: districtOwner.id }).from(districtOwner).where(eq(districtOwner.salespersonId, sp.id)).limit(1);
    if (r || d) return retire();
    try {
      await tx(db, async (t) => {
        await t.delete(salesperson).where(eq(salesperson.id, sp.id));
        await audit(t, a, { table: "salesperson", rowId: sp.id, cityId: sp.cityId, action: "delete", before: sp });
      });
    } catch (e) {
      const pg = (e as { code?: string; cause?: { code?: string } });
      if (pg.code === "23503" || pg.cause?.code === "23503") return retire(); // 其他表还引用着它（外键）
      throw e;
    }
    return { ok: true, kept: false };
  });
};

/** 只有这几项可以带小数；其他都是整数 */
const FLOAT_KEYS = new Set<string>(["trip_km", "warn_gap_mult", "drop_ratio", "boost_ratio"]);

/** 新值的形状要和默认值一样；数字都要大于 0，比例不超过 1；名额每天 0–QUOTA_MAX；用奶档位从小到大 */
export function settingProblem(key: SettingKey, v: unknown): string | null {
  const d = DEFAULT_SETTINGS[key].value;
  const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
  if (typeof d === "number") {
    if (!isNum(v) || v <= 0) return "要填大于 0 的数";
    if (!FLOAT_KEYS.has(key) && !Number.isInteger(v)) return "要填整数";
    if (key.endsWith("_ratio") && v > 1) return "比例要在 0 到 1 之间";
    return null;
  }
  if (!Array.isArray(v) || v.length !== d.length || !v.every((x) => isNum(x) && Number.isInteger(x) && x >= 0)) return `要填 ${d.length} 个不小于 0 的整数`;
  if (key === "day_quota" && v.some((x) => x > QUOTA_MAX)) return `每天名额最多 ${QUOTA_MAX}`;
  if (key === "milk_box_tiers" && !(v[0] > 0 && v.every((x, i) => i === 0 || x > v[i - 1]))) return "档位要从小到大、都大于 0";
  return null;
}
