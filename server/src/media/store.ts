import { createReadStream } from "node:fs";
// 照片、录音的文件存储。两种实现，接口相同：
// - oss：正式 / 测试环境。门头照由手机拿“临时上传许可”（签名 URL）直传 OSS；服务器用内网地址读写（转码后的录音）。
// - local：本机开发与自动测试。文件放 server/var/media，上传走本服务的 /api/media/local（同样带签名、会过期）。
// 对象键只能在 photo/、audio/ 两个前缀下（RAM 策略只放这两个，生命周期与 media_retention_days 一致，见 docs/handover.md）。
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { copyFile, link, mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Ticket = { method: "PUT"; url: string; headers: Record<string, string> };
export interface MediaStore {
  kind: "local" | "oss";
  /** 给手机的临时上传许可：PUT 到 url，带上 headers */
  ticket(key: string, contentType: string, ttlSec?: number): Ticket;
  /** 浏览器能直接打开的临时地址（看照片、听录音） */
  viewUrl(key: string, ttlSec?: number): string;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  putFile(key: string, file: string, size: number, contentType: string): Promise<void>;
  header(key: string): Promise<Buffer | null>;
  remove(key: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  exists(key: string): Promise<{ size: number } | null>;
}

export const mediaEnvironment = () => process.env.APP_ENV ?? "dev";
export const PHOTO_HEAD_BYTES = 32;
export const NO_OVERWRITE = "x-oss-forbid-overwrite";

const KEY_RE = /^(photo|audio)\/[A-Za-z0-9][A-Za-z0-9/_.-]*$/;
const MEDIA_KEY_FORMAT = {
  photo: /^photo\/([^/]+)\/[^/]+\/[^/]+$/,
  audio: /^audio\/([^/]+)\/[^/]+\/\d{4}-(?:0[1-9]|1[0-2])\/[^/]+$/,
};
const validKey = (key: string) => KEY_RE.test(key) && !key.includes("..") && !key.includes("//");

export function isCurrentMediaKey(kind: keyof typeof MEDIA_KEY_FORMAT, key: string) {
  return validKey(key) && MEDIA_KEY_FORMAT[kind].exec(key)?.[1] === mediaEnvironment();
}

export function checkKey(key: string) {
  if (!validKey(key)) throw new Error(`对象键不合法：${key}`);
  return key;
}
export const mimeOf = (key: string) => key.endsWith(".jpg") ? "image/jpeg" : key.endsWith(".png") ? "image/png" : key.endsWith(".webp") ? "image/webp" : key.endsWith(".heic") ? "image/heic" : key.endsWith(".m4a") ? "audio/mp4" : key.endsWith(".webm") ? "audio/webm"
  : key.endsWith(".mp4") ? "audio/mp4" : "application/octet-stream";

const hmac = (secret: string, s: string, alg: "sha1" | "sha256" = "sha256") => createHmac(alg, secret).update(s).digest("base64");
const now = () => Math.floor(Date.now() / 1000);

/** 本机：文件放目录里；签名用进程内密钥（MEDIA_SECRET 没给就每次启动随机一个） */
export function localStore(root: string, secret = process.env.MEDIA_SECRET ?? randomBytes(24).toString("hex")): MediaStore & { verify(verb: string, key: string, exp: number, sig: string): boolean; path(key: string): string; putOnce(key: string, body: Buffer): Promise<void> } {
  const sign = (verb: string, key: string, exp: number) => hmac(secret, `${verb}\n${key}\n${exp}`).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" })[c]!);
  const url = (verb: string, key: string, ttl: number) => {
    const exp = now() + ttl;
    return `/api/media/local?key=${encodeURIComponent(key)}&exp=${exp}&sig=${sign(verb, key, exp)}`;
  };
  const path = (key: string) => join(root, checkKey(key));
  return {
    kind: "local",
    path,
    verify: (verb, key, exp, sig) => exp >= now() && sign(verb, key, exp) === sig,
    ticket: (key, contentType, ttl = 900) => ({ method: "PUT", url: url("PUT", checkKey(key), ttl), headers: { "content-type": contentType, [NO_OVERWRITE]: "true" } }),
    viewUrl: (key, ttl = 600) => url("GET", checkKey(key), ttl),
    async put(key, body) { const p = path(key); await mkdir(dirname(p), { recursive: true }); await writeFile(p, body); },
    async putOnce(key, body) {
      const p = path(key), temporary = `${p}.${randomUUID()}.part`;
      await mkdir(dirname(p), { recursive: true });
      try {
        await writeFile(temporary, body, { flag: "wx" });
        await link(temporary, p);
      } finally {
        await rm(temporary, { force: true });
      }
    },
    async putFile(key, file) { const p = path(key); await mkdir(dirname(p), { recursive: true }); await copyFile(file, p); },
    async header(key) {
      const f = await open(path(key), "r").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });
      if (!f) return null;
      try {
        const b = Buffer.alloc(PHOTO_HEAD_BYTES);
        const { bytesRead } = await f.read(b);
        return b.subarray(0, bytesRead);
      } finally { await f.close(); }
    },
    async remove(key) { await rm(path(key), { force: true }); },
    async get(key) { try { return await readFile(path(key)); } catch { return null; } },
    async exists(key) { try { const s = await stat(path(key)); return { size: s.size }; } catch { return null; } },
  };
}

/**
 * 阿里云 OSS，V1 签名。
 * 手机走公网地址（publicHost），服务器走内网地址（internalHost）。CORS 只放自己的域名（见 docs/handover.md）。
 */
export function ossStore(o: { bucket: string; publicHost: string; internalHost: string; keyId: string; keySecret: string }): MediaStore {
  const enc = (key: string) => key.split("/").map(encodeURIComponent).join("/");
  const presign = (host: string, verb: string, key: string, contentType: string, ttl: number, noOverwrite = false) => {
    const exp = now() + ttl;
    const sig = hmac(o.keySecret, `${verb}\n\n${contentType}\n${exp}\n${noOverwrite ? NO_OVERWRITE + ":true\n" : ""}/${o.bucket}/${key}`, "sha1");
    return `https://${o.bucket}.${host}/${enc(key)}?OSSAccessKeyId=${encodeURIComponent(o.keyId)}&Expires=${exp}&Signature=${encodeURIComponent(sig)}`;
  };
  return {
    kind: "oss",
    ticket: (key, contentType, ttl = 900) => ({ method: "PUT", url: presign(o.publicHost, "PUT", checkKey(key), contentType, ttl, true), headers: { "content-type": contentType, [NO_OVERWRITE]: "true" } }),
    viewUrl: (key, ttl = 600) => presign(o.publicHost, "GET", checkKey(key), "", ttl),
    async put(key, body, contentType) {
      const r = await fetch(presign(o.internalHost, "PUT", checkKey(key), contentType, 300), { method: "PUT", body: new Uint8Array(body), headers: { "content-type": contentType } });
      if (!r.ok) throw new Error(`OSS 写入失败（${r.status}）`);
    },
    async putFile(key, file, size, contentType) {
      const r = await fetch(presign(o.internalHost, "PUT", checkKey(key), contentType, 300), {
        method: "PUT", body: createReadStream(file), duplex: "half", signal: AbortSignal.timeout(60_000),
        headers: { "content-type": contentType, "content-length": String(size) },
      } as unknown as RequestInit);
      if (!r.ok) throw new Error(`OSS 写入失败（${r.status}）`);
    },
    async header(key) {
      const r = await fetch(presign(o.internalHost, "GET", checkKey(key), "", 300), { headers: { range: `bytes=0-${PHOTO_HEAD_BYTES - 1}` }, signal: AbortSignal.timeout(15_000) });
      if (r.status === 404) return null;
      if (r.status !== 206) {
        await r.body?.cancel();
        throw new Error(`OSS 读取文件头失败（${r.status}）`);
      }
      return Buffer.from(await r.arrayBuffer());
    },
    async remove(key) {
      const r = await fetch(presign(o.internalHost, "DELETE", checkKey(key), "", 300), { method: "DELETE", signal: AbortSignal.timeout(15_000) });
      if (!r.ok && r.status !== 404) throw new Error(`OSS 删除失败（${r.status}）`);
    },
    async get(key) {
      const r = await fetch(presign(o.internalHost, "GET", checkKey(key), "", 300));
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`OSS 读取失败（${r.status}）`);
      return Buffer.from(await r.arrayBuffer());
    },
    async exists(key) {
      const r = await fetch(presign(o.internalHost, "HEAD", checkKey(key), "", 300), { method: "HEAD", signal: AbortSignal.timeout(15_000) });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`OSS 查询失败（${r.status}）`);
      return { size: Number(r.headers.get("content-length") ?? 0) };
    },
  };
}

const VAR = resolve(fileURLToPath(new URL("../../var", import.meta.url)));
/** 录音分块的暂存目录（收齐后拼接转码，再进存储） */
export const spoolDir = () => process.env.SPOOL_DIR ?? join(VAR, "spool");

let current: MediaStore | null = null;
/** 有 OSS 钥匙就用 OSS，否则用本机目录；正式环境必须是 OSS */
export function mediaStore(): MediaStore {
  if (current) return current;
  const e = process.env;
  if (e.OSS_BUCKET && e.OSS_ACCESS_KEY_ID && e.OSS_ACCESS_KEY_SECRET) {
    const region = e.OSS_REGION ?? "cn-hangzhou";
    current = ossStore({ bucket: e.OSS_BUCKET, keyId: e.OSS_ACCESS_KEY_ID, keySecret: e.OSS_ACCESS_KEY_SECRET,
      publicHost: e.OSS_ENDPOINT_PUBLIC ?? `oss-${region}.aliyuncs.com`, internalHost: e.OSS_ENDPOINT_INTERNAL ?? `oss-${region}-internal.aliyuncs.com` });
  } else {
    if (e.APP_ENV === "production") throw new Error("正式环境要配 OSS（/etc/fieldops/app.env 的 OSS_BUCKET 与钥匙）");
    current = localStore(e.MEDIA_DIR ?? join(VAR, "media"));
  }
  return current;
}
/** 测试里换成临时目录 */
export const setMediaStore = (s: MediaStore | null) => { current = s; };
