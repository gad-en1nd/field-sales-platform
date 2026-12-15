import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";

// 密码哈希用 Node 自带的 scrypt，不装原生依赖。格式：scrypt$N$r$p$盐$哈希（base64）
const N = 16384, R = 8, P = 1, LEN = 32;

const scrypt = (pw: string, salt: Buffer, len: number, opt: { N: number; r: number; p: number }) =>
  new Promise<Buffer>((ok, fail) => scryptCb(pw, salt, len, opt, (e, k) => (e ? fail(e) : ok(k))));

export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, LEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(pw: string, stored: string) {
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = await scrypt(pw, Buffer.from(salt, "base64"), want.length, { N: Number(n), r: Number(r), p: Number(p) });
  return got.length === want.length && timingSafeEqual(got, want);
}

/** 密码规则：至少 8 位，同时有字母和数字 */
export function passwordProblem(pw: string): string | null {
  if (pw.length < 8) return "密码至少 8 位";
  if (pw.length > 64) return "密码最多 64 位";
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return "密码要同时有字母和数字";
  return null;
}
