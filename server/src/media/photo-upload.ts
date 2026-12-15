import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import type { Actor } from "../access/policy.ts";
import { HttpError } from "../app.ts";
import type { Db } from "../db/client.ts";
import { photoUpload } from "../db/schema/index.ts";
import { isCurrentMediaKey, mediaEnvironment, mediaStore, mimeOf } from "./store.ts";

export const PHOTO_LIMIT = 8 * 1024 * 1024;
const TICKET_SECONDS = 900;
const MAX_PENDING_UPLOADS = 30;
export const PHOTO_EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic" } as const;
type Target = { purpose: "checkin"; storeId: number } | { purpose: "store_report"; reportClientId: string };
type PhotoType = keyof typeof PHOTO_EXT;

export async function issuePhotoUpload(db: Db, actor: Actor, city: { id: number; code: string }, target: Target, contentType: PhotoType) {
  return db.transaction(async (t) => {
    await t.execute(sql`select pg_advisory_xact_lock(hashtextextended('photo_upload:' || ${String(actor.userId)}, 0))`);
    const [pending] = await t.select({ n: sql<number>`count(*)::int` }).from(photoUpload).where(and(
      eq(photoUpload.userId, actor.userId), eq(photoUpload.status, "pending"), gt(photoUpload.expiresAt, new Date()),
    ));
    if (pending!.n >= MAX_PENDING_UPLOADS) throw new HttpError(429, "too_many_uploads", "待用照片上传许可过多，请先提交已上传的照片或稍后重试");
    const uploadId = randomUUID(), environment = mediaEnvironment();
    const key = `photo/${environment}/${city.code}/${uploadId}.${PHOTO_EXT[contentType]}`;
    const expiresAt = new Date(Date.now() + TICKET_SECONDS * 1000);
    const ticket = mediaStore().ticket(key, contentType, TICKET_SECONDS);
    await t.insert(photoUpload).values({
      id: uploadId, environment, objectKey: key, cityId: city.id, userId: actor.userId, roleId: actor.roleId,
      salespersonId: actor.salespersonId!, expiresAt, ...target,
    });
    return { uploadId, key, expiresAt, ...ticket };
  });
}

function photoMime(b: Buffer): PhotoType | null {
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (b.length >= 16 && b.toString("ascii", 4, 8) === "ftyp") {
    const end = Math.min(b.readUInt32BE(0), b.length);
    const isHeic = (at: number) => at + 4 <= end && /^(heic|heix|hevc|hevx|heim|heis|hevm|hevs)$/.test(b.toString("ascii", at, at + 4));
    if (isHeic(8)) return "image/heic";
    for (let at = 16; at + 4 <= end; at += 4) if (isHeic(at)) return "image/heic";
  }
  return null;
}

/** 调用方在同一事务中关联照片。按上传编号加锁，多个照片并发关联时锁顺序一致。 */
export async function consumePhotos(t: Db, actor: Actor, cityId: number, target: Target, ids: string[]) {
  if (!ids.length || new Set(ids).size !== ids.length) throw new HttpError(400, "bad_request", "照片编号重复");
  const uploads = await t.select().from(photoUpload).where(and(
    inArray(photoUpload.id, ids), eq(photoUpload.environment, mediaEnvironment()), eq(photoUpload.cityId, cityId),
    eq(photoUpload.userId, actor.userId), eq(photoUpload.roleId, actor.roleId), eq(photoUpload.salespersonId, actor.salespersonId!),
    eq(photoUpload.purpose, target.purpose), eq(photoUpload.status, "pending"), gt(photoUpload.expiresAt, new Date()),
    target.purpose === "checkin" ? eq(photoUpload.storeId, target.storeId) : eq(photoUpload.reportClientId, target.reportClientId),
  )).orderBy(asc(photoUpload.id)).for("update");
  if (uploads.length !== ids.length) throw new HttpError(409, "photo_missing", "照片上传许可无效，请重新上传");
  const ms = mediaStore();
  const verified = new Map<string, { key: string; size: number }>();
  for (const u of uploads) {
    const head = await ms.exists(u.objectKey);
    if (!head) throw new HttpError(409, "photo_missing", "门头照还没传完，稍后会自动重试");
    const b = Number.isSafeInteger(head.size) && head.size > 0 && head.size <= PHOTO_LIMIT ? await ms.header(u.objectKey) : null;
    if (!b || photoMime(b) !== mimeOf(u.objectKey)) {
      await ms.remove(u.objectKey);
      throw new HttpError(400, "bad_request", "门头照格式不符或超过 8 MiB");
    }
    verified.set(u.id, { key: u.objectKey, size: head.size });
  }
  await t.update(photoUpload).set({ status: "consumed" }).where(inArray(photoUpload.id, ids));
  return verified;
}

export async function cleanUnclaimedUploads(db: Db, now = new Date(), dryRun = false) {
  const ready = and(eq(photoUpload.environment, mediaEnvironment()), eq(photoUpload.status, "pending"), lte(photoUpload.expiresAt, now));
  const result = { count: 0, skipped: 0, failed: 0 };
  let last: string | undefined;
  for (;;) {
    const rows = await db.transaction(async (t) => {
      const query = t.select({ id: photoUpload.id, key: photoUpload.objectKey }).from(photoUpload)
        .where(and(ready, last === undefined ? undefined : gt(photoUpload.id, last))).orderBy(asc(photoUpload.id)).limit(100);
      const rows = dryRun ? await query : await query.for("update", { skipLocked: true });
      for (const r of rows) {
        if (!isCurrentMediaKey("photo", r.key)) {
          result.skipped++;
        } else if (!dryRun) {
          try {
            await mediaStore().remove(r.key);
          } catch {
            result.failed++;
            continue;
          }
        }
        if (!dryRun) await t.delete(photoUpload).where(eq(photoUpload.id, r.id));
        result.count++;
      }
      return rows;
    });
    if (!rows.length) return result;
    last = rows.at(-1)!.id;
  }
}
