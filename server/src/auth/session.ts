import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { config } from "../config.ts";
import type { Db } from "../db/client.ts";
import { authSession } from "../db/schema/index.ts";
import { getSetting } from "../domain/settings.ts";

export const sessionCookieName = () => config.secureCookie ? "__Host-fo_session" : "fo_session";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** 新建会话：令牌只发给浏览器，库里存哈希（库被拿走也冒充不了） */
export async function createSession(db: Db, userId: number, userAgent?: string) {
  const token = randomBytes(32).toString("base64url");
  const { value: days } = await getSetting(db, "session_days");
  const expiresAt = new Date(Date.now() + days * 86400_000);
  const [s] = await db.insert(authSession).values({
    userId, tokenHash: sha256(token), expiresAt, userAgent: userAgent?.slice(0, 300),
  }).returning();
  return { token, session: s!, maxAge: days * 86400 };
}

export async function findSession(db: Db, token: string | undefined) {
  if (!token) return null;
  const [s] = await db.select().from(authSession).where(and(
    eq(authSession.tokenHash, sha256(token)), isNull(authSession.revokedAt), gt(authSession.expiresAt, new Date()),
  ));
  return s ?? null;
}

export async function revokeSessionToken(db: Db, token: string | undefined) {
  if (!token) return;
  await db.update(authSession).set({ revokedAt: new Date() })
    .where(and(eq(authSession.tokenHash, sha256(token)), isNull(authSession.revokedAt)));
}

export async function revokeUserSessions(db: Db, userId: number) {
  await db.update(authSession).set({ revokedAt: new Date() })
    .where(and(eq(authSession.userId, userId), isNull(authSession.revokedAt)));
}
