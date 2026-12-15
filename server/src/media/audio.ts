// 手机每 10 秒交一块。按顺序流式拼接，再用 ffmpeg 转为单声道 32 kbps AAC。
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { and, eq, inArray, lt } from "drizzle-orm";
import { HttpError } from "../app.ts";
import type { Db } from "../db/client.ts";
import { recording } from "../db/schema/index.ts";
import { spoolDir } from "./store.ts";

const run = promisify(execFile);
const FFMPEG = () => process.env.FFMPEG_PATH ?? "ffmpeg";
const FFPROBE = () => process.env.FFPROBE_PATH ?? "ffprobe";

export const RECORDING_SECONDS = 60 * 60;
export const RECORDING_CHUNKS = RECORDING_SECONDS / 10 + 2;
export const RECORDING_CHUNK_BYTES = 4 * 1024 * 1024;
// 60 分钟 × 32 kbps 约 14.4 MB，留编码波动及容器开销。
export const RECORDING_MAX_BYTES = 32 * 1024 * 1024;
export const RECORDING_SPOOL_BYTES = 384 * 1024 * 1024;
export const RECORDING_ACTIVE_PER_USER = 3;
export const RECORDING_IDLE_MS = 24 * 3600_000;
export const RECORDING_ACTIVE = ["录制中", "待上传"];

const root = () => join(spoolDir(), "rec");
const dirOf = (clientId: string) => join(root(), clientId);
const chunkFile = (clientId: string, seq: number) => join(dirOf(clientId), String(seq).padStart(5, "0"));
function absent(e: NodeJS.ErrnoException) { if (e.code !== "ENOENT") throw e; }
const entries = (d: string): Promise<string[]> => readdir(d).catch((e: NodeJS.ErrnoException) => { absent(e); return []; });
const fileSize = (f: string) => stat(f).then((s) => s.size).catch((e: NodeJS.ErrnoException) => { absent(e); return 0; });

export async function chunksOf(clientId: string) {
  return (await entries(dirOf(clientId))).filter((f) => /^\d{5}$/.test(f)).map(Number).sort((a, b) => a - b);
}

async function chunkBytes(clientId: string) {
  let bytes = 0;
  for (const seq of await chunksOf(clientId)) bytes += await fileSize(chunkFile(clientId, seq));
  return bytes;
}

/** 调用方持有录音行锁和暂存配额锁。为原始块、拼接文件和转码文件预留空间。 */
export async function saveChunk(clientId: string, seq: number, body: Buffer) {
  const target = chunkFile(clientId, seq);
  const previous = await fileSize(target);
  const total = await chunkBytes(clientId) - previous + body.length;
  if (total > RECORDING_MAX_BYTES) throw new HttpError(413, "too_large", "这段录音超过总大小上限");
  let reserved = total * 3 + previous; // 原子替换时旧块短暂并存
  for (const id of await entries(root())) {
    if (!/^[\da-f-]{36}$/i.test(id)) continue;
    if (id !== clientId) reserved += 3 * await chunkBytes(id);
    for (const f of await entries(dirOf(id))) if (/^\d{5}\.part$/.test(f)) reserved += await fileSize(join(dirOf(id), f));
  }
  if (reserved > RECORDING_SPOOL_BYTES) throw new HttpError(507, "spool_full", "录音暂存空间已满，请稍后重试");
  const temp = target + ".part";
  await mkdir(dirOf(clientId), { recursive: true });
  try {
    await writeFile(temp, body);
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

export const missingChunks = (have: number[], n: number) => {
  const found = new Set(have);
  return Array.from({ length: n }, (_, i) => i).filter((i) => !found.has(i));
};

type Transcoded = { file: string; size: number; ext: "m4a" | "webm" | "mp4"; mime: string; durationS: number | null; transcoded: boolean };

export async function assemble(clientId: string, n: number, srcMime: string): Promise<Transcoded> {
  const srcExt = srcMime.includes("mp4") || srcMime.includes("aac") ? "mp4" : "webm";
  const work = join(dirOf(clientId), "work");
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const inp = join(work, `in.${srcExt}`), out = join(work, "out.m4a");
  async function* parts() {
    for (let i = 0; i < n; i++) yield* createReadStream(chunkFile(clientId, i));
  }
  await pipeline(parts(), createWriteStream(inp));
  const size = await fileSize(inp);
  try {
    await run(FFMPEG(), ["-hide_banner", "-loglevel", "error", "-y", "-protocol_whitelist", "file,pipe",
      "-f", srcExt === "mp4" ? "mov" : "matroska", "-i", inp, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "aac",
      "-b:a", "32k", "-t", String(RECORDING_SECONDS), "-fs", String(size), out], { timeout: 180_000 });
    const encoded = await fileSize(out);
    if (encoded > 0 && encoded < size) {
      return { file: out, size: encoded, ext: "m4a", mime: "audio/mp4", durationS: await probe(out), transcoded: true };
    }
  } catch {
    // 保留可补转码的原格式。
  }
  return { file: inp, size, ext: srcExt, mime: srcExt === "mp4" ? "audio/mp4" : "audio/webm", durationS: null, transcoded: false };
}

async function probe(file: string) {
  try {
    const { stdout } = await run(FFPROBE(), ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { timeout: 30_000 });
    const s = Number.parseFloat(stdout.trim());
    return Number.isFinite(s) ? Math.round(s) : null;
  } catch { return null; }
}

export const dropChunks = (clientId: string) => rm(dirOf(clientId), { recursive: true, force: true });
export const dropAssembly = (clientId: string) => rm(join(dirOf(clientId), "work"), { recursive: true, force: true });

export async function cleanAbandonedRecordings(db: Db, now = new Date(), dryRun = false) {
  const cutoff = new Date(now.getTime() - RECORDING_IDLE_MS);
  let cleaned = 0;
  for (const clientId of await entries(root())) {
    if (!/^[\da-f-]{36}$/i.test(clientId)) continue;
    cleaned += await db.transaction(async (t) => {
      const [r] = await t.select().from(recording).where(eq(recording.clientId, clientId)).for("update", { skipLocked: true });
      if (!r) return 0;
      const active = RECORDING_ACTIVE.includes(r.status);
      if (active && r.createdAt >= cutoff) return 0;
      if (!dryRun) {
        await dropChunks(clientId);
        if (active) await t.update(recording).set({ status: "失败", interrupted: true }).where(eq(recording.id, r.id));
      }
      return 1;
    });
  }
  const unused = and(lt(recording.createdAt, cutoff), inArray(recording.status, RECORDING_ACTIVE));
  if (dryRun) {
    const dirs = await entries(root());
    const rows = await db.select({ id: recording.clientId }).from(recording).where(unused);
    return cleaned + rows.filter((r) => !dirs.includes(r.id)).length;
  }
  const rows = await db.update(recording).set({ status: "失败", interrupted: true })
    .where(unused).returning({ id: recording.clientId });
  return cleaned + rows.length;
}
