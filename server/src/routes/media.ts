// 看照片、听录音：先按拜访记录的权限查，再跳到对象存储的临时地址。
// 本机开发没有 OSS，文件放 server/var/media，由这里的 /api/media/local 收发（同样带签名、会过期）。
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { canDoOps, canViewCheckin, canViewCity } from "../access/policy.ts";
import { actorOf, deny, HttpError, notFound } from "../app.ts";
import type { Db } from "../db/client.ts";
import { checkin, photo, recording, store, storeReport } from "../db/schema/index.ts";
import { hiddenFrom, visitCutoff } from "../access/visits.ts";
import { ymd } from "../domain/week.ts";
import { PHOTO_LIMIT } from "../media/photo-upload.ts";
import { localStore, mediaStore, mimeOf, NO_OVERWRITE } from "../media/store.ts";

export const mediaRoutes = (db: Db) => async (app: FastifyInstance) => {
  app.addContentTypeParser(/^(image\/|audio\/|application\/octet-stream)/, { parseAs: "buffer", bodyLimit: PHOTO_LIMIT }, (_req, body, done) => done(null, body));

  const local = () => {
    const ms = mediaStore();
    if (ms.kind !== "local") throw notFound();
    return ms as ReturnType<typeof localStore>;
  };
  const sigQ = z.object({ key: z.string(), exp: z.coerce.number().int(), sig: z.string() });

  app.put("/api/media/local", { bodyLimit: PHOTO_LIMIT }, async (req) => {
    const q = sigQ.parse(req.query), ms = local();
    if (req.headers[NO_OVERWRITE] !== "true" || req.headers["content-type"] !== mimeOf(q.key) || !ms.verify("PUT", q.key, q.exp, q.sig)) throw new HttpError(403, "forbidden", "上传许可无效或已过期");
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, "bad_request", "文件是空的");
    if (req.body.length > PHOTO_LIMIT) throw new HttpError(413, "too_large", "文件太大");
    try {
      await ms.putOnce(q.key, req.body);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      throw new HttpError(409, "conflict", "照片已上传");
    }
    return { ok: true };
  });

  app.get("/api/media/local", async (req, reply) => {
    const q = sigQ.parse(req.query), ms = local();
    if (!ms.verify("GET", q.key, q.exp, q.sig)) throw new HttpError(403, "forbidden", "链接已过期，请刷新页面");
    const b = await ms.get(q.key);
    if (!b) throw notFound("文件不在了");
    return reply.header("content-type", mimeOf(q.key)).header("cache-control", "private, max-age=600").send(b);
  });

  // 门头照：打卡的按拜访记录权限；上报新店的只有上报人和本城运营
  app.get("/api/media/photo/:id", async (req, reply) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const a = actorOf(req);
    const [p] = await db.select().from(photo).where(eq(photo.id, id));
    if (!p) throw notFound("没有这张照片");
    const now = new Date();
    if (p.checkinId) {
      const [r] = await db.select({ c: checkin, s: store }).from(checkin).innerJoin(store, eq(store.id, checkin.storeId)).where(eq(checkin.id, p.checkinId));
      if (!r || await hiddenFrom(db, a, r.s) || !canViewCheckin(a, r.s, r.c, await visitCutoff(db, a, r.s, now), now)) throw notFound("没有这张照片");
    } else {
      const [r] = await db.select({ rep: storeReport, s: store }).from(storeReport).innerJoin(store, eq(store.id, storeReport.storeId)).where(eq(storeReport.id, p.storeReportId!));
      if (!r || await hiddenFrom(db, a, r.s) || !canViewCity(a, r.s.cityId) || !(canDoOps(a, "monthly.confirm", r.s.cityId) || (a.role === "sales" && a.salespersonId === r.rep.reporterSpId))) throw notFound("没有这张照片");
    }
    if (p.deletedAt || p.expiresOn <= ymd(now)) throw new HttpError(410, "expired", "照片已到期删除");
    return reply.redirect(mediaStore().viewUrl(p.objectKey));
  });

  app.get("/api/media/recording/:clientId", async (req, reply) => {
    const { clientId } = z.object({ clientId: z.uuid() }).parse(req.params);
    const a = actorOf(req);
    const [r] = await db.select({ r: recording, s: store }).from(recording).innerJoin(store, eq(store.id, recording.storeId)).where(eq(recording.clientId, clientId));
    const now = new Date();
    if (!r || await hiddenFrom(db, a, r.s) || !canViewCheckin(a, r.s, {
      salespersonId: r.r.salespersonId, deviceTime: r.r.startedAt,
    }, await visitCutoff(db, a, r.s, now), now)) throw deny("听不到这段录音");
    if (r.r.deletedAt || r.r.expiresOn <= ymd(now)) throw new HttpError(410, "expired", "录音已到期删除");
    if (!r.r.objectKey) throw new HttpError(409, "conflict", `录音还没处理完（${r.r.status}）`);
    return reply.redirect(mediaStore().viewUrl(r.r.objectKey));
  });
};
