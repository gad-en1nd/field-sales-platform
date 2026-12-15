import { randomUUID } from "node:crypto";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { eq } from "drizzle-orm";
import { ZodError } from "zod";
import { loadActor } from "./access/actor.ts";
import type { Actor } from "./access/policy.ts";
import { findSession, sessionCookieName } from "./auth/session.ts";
import { config } from "./config.ts";
import type { Db } from "./db/client.ts";
import { appUser, authPassword, authSession } from "./db/schema/index.ts";
import { adminRoutes } from "./routes/admin.ts";
import { areaRoutes } from "./routes/areas.ts";
import { checkRoutes } from "./routes/checks.ts";
import { monthlyRoutes } from "./routes/monthly.ts";
import { dataRoutes } from "./routes/data.ts";
import { brandRoutes } from "./routes/brands.ts";
import { planRoutes } from "./routes/plan.ts";
import { reportRoutes } from "./routes/report.ts";
import { authRoutes } from "./routes/auth.ts";
import { geoRoutes } from "./routes/geo.ts";
import { mediaRoutes } from "./routes/media.ts";
import { salesRoutes } from "./routes/sales.ts";
import { storeRoutes } from "./routes/stores.ts";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export const deny = (message = "没有权限") => new HttpError(403, "forbidden", message);
export const notFound = (message = "找不到") => new HttpError(404, "not_found", message);

declare module "fastify" {
  interface FastifyRequest {
    session: typeof authSession.$inferSelect | null;
    actor: Actor | null;
    mustChange: boolean;
  }
}

/** 不登录也能访问的接口 */
const PUBLIC = new Set(["/api/auth/login", "/api/time", "/api/health"]);
/** 登录了但还没选身份 / 还没改初始密码时，只能用这些 */
const PRE_ROLE = new Set(["/api/me", "/api/auth/role", "/api/auth/password", "/api/auth/logout"]);
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const FIELD_NAME: Record<string, string> = {
  phone: "手机号要填 11 位数字", password: "密码不符合要求", name: "姓名不能为空", code: "编号不正确", city: "请选择城市", salesperson: "请选择销售档案", role: "请选择身份",
  reason: "请选择原因", note: "备注太长", quota: "名额超出范围", day: "日期不正确", store: "请选择门店",
};
/** 校验失败给人看的说法，不把校验库的原文露给用户 */
const fieldProblem = (k: string) => FIELD_NAME[k] ?? "填写内容有误，请检查后重试";

/** 服务端日志里的异常：去掉 Drizzle 附在 message 里的 SQL 参数、把 11 位手机号打码，堆栈只留调用位置 */
export function safeErrorLine(err: unknown) {
  const e = err as { name?: string; code?: string; message?: string; stack?: string };
  const scrub = (s: string) => s.replace(/\nparams:[\s\S]*$/, "\nparams: <省略>").replace(/(?<!\d)1\d{10}(?!\d)/g, "1**********").slice(0, 800);
  const where = (e.stack ?? "").split("\n").filter((l) => l.trimStart().startsWith("at ")).slice(0, 6).join("\n");
  return `${e.name ?? "Error"}${e.code ? `(${e.code})` : ""}: ${scrub(e.message ?? String(err))}\n${where}`;
}

export function buildApp(db: Db) {
  // 只信本机 Nginx 转来的 X-Forwarded-For（Nginx 会覆盖写真实来源）；直接打到后端端口的请求不信这个头
  const app = Fastify({ logger: false, trustProxy: "127.0.0.1", genReqId: () => randomUUID().slice(0, 8) });
  app.register(cookie);
  app.decorateRequest("session", null);
  app.decorateRequest("actor", null);
  app.decorateRequest("mustChange", false);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, message: err.message });
    if (err instanceof ZodError) {
      const fields: Record<string, string> = {};
      for (const i of err.issues) { const k = String(i.path.at(-1) ?? ""); fields[k] ??= fieldProblem(k); }
      return reply.status(400).send({ error: "bad_request", message: Object.values(fields).join("；"), fields });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) {
      // 只记请求编号、方法和路由模板（不带查询串），异常去掉 SQL 参数
      console.error(`[${req.id}] ${req.method} ${req.routeOptions.url ?? "?"} ${safeErrorLine(err)}`);
      return reply.status(status).send({ error: "server_error", message: "服务器出错了", requestId: req.id });
    }
    return reply.status(status).send({ error: "bad_request", message: (err as Error).message });
  });

  // 接口响应一律不进浏览器和代理缓存（含手机号、联系方式、签名地址的 JSON 和跳转）
  app.addHook("onSend", async (req, reply) => {
    if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
  });

  app.addHook("onRequest", async (req) => {
    if (!req.url.startsWith("/api/") || !WRITE_METHODS.has(req.method)) return;
    const { origin, "sec-fetch-site": site } = req.headers;
    if (origin !== undefined ? !config.publicOrigins.includes(origin) : site === "cross-site" || site === "same-site") {
      throw new HttpError(403, "bad_origin", "请求来源不受信任");
    }
  });

  // 登录检查放在 onRequest：先认人、再解析请求体，没登录的人发来的大请求体不会被读进内存。
  // 放进 after()，保证排在 @fastify/cookie 解析 cookie 的钩子后面。
  app.after(() => app.addHook("onRequest", async (req: FastifyRequest, _reply: FastifyReply) => {
    const path = req.routeOptions.url ?? req.url;
    if (!path.startsWith("/api/") || PUBLIC.has(path)) return;
    const s = await findSession(db, req.cookies[sessionCookieName()]);
    if (!s) throw new HttpError(401, "unauthenticated", "请先登录");
    const [u] = await db.select({ status: appUser.status, isTest: appUser.isTest, mustChange: authPassword.mustChange })
      .from(appUser).leftJoin(authPassword, eq(authPassword.userId, appUser.id)).where(eq(appUser.id, s.userId));
    if (!u || u.status !== "在职") throw new HttpError(401, "unauthenticated", "账号已停用");
    // 测试账号在关掉测试账号的环境里：已有会话也立即失效（不用等过期）
    if (u.isTest && !config.allowTestAccounts) throw new HttpError(401, "unauthenticated", "账号已停用");
    req.session = s;
    req.mustChange = !!u.mustChange;
    if (s.activeRoleId) req.actor = await loadActor(db, s.userId, s.activeRoleId);
    if (PRE_ROLE.has(path)) return;
    if (req.mustChange) throw new HttpError(403, "must_change_password", "首次登录请先修改密码");
    if (!req.actor) throw new HttpError(403, "role_required", "请先选择身份");
  }));

  app.get("/api/health", async () => ({ ok: true }));
  app.register(authRoutes(db));
  app.register(geoRoutes(db));
  app.register(storeRoutes(db));
  app.register(adminRoutes(db));
  app.register(areaRoutes(db));
  app.register(checkRoutes(db));
  app.register(reportRoutes(db));
  app.register(planRoutes(db));
  app.register(monthlyRoutes(db));
  app.register(dataRoutes(db));
  app.register(brandRoutes(db));
  app.register(salesRoutes(db));
  app.register(mediaRoutes(db));
  return app;
}

/** 路由里取当前身份（preHandler 已保证非空） */
export const actorOf = (req: FastifyRequest) => req.actor!;
