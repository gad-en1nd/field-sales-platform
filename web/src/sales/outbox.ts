// 发件箱按账号与销售身份保存。每次同步验证 Cookie 所代表的账号和身份。
import { reactive, watch } from "vue";
import { platform } from "@/adapters/web";
import { accountScope, requireAccountScope, withSessionLock, withTimeout, type AccountScope } from "@/adapters/web/account";
import { gatePaused, GATE_MESSAGE } from "@/adapters/web/gate";
import { apiRequest, ApiError, verifyAccount } from "@/api/client";
import { jobId } from "./ids";
import { uploadPhoto, type LocalPhoto, type UploadedPhoto } from "./photos";

type Base = { id: string; tries: number; dead?: string; at: string; label: string };
type PhotoJob = { uploaded?: UploadedPhoto[]; renewals?: number } & (
  | { kind: "checkin"; body: Record<string, unknown> & { store: string; photos: LocalPhoto[] } }
  | { kind: "store-report"; body: Record<string, unknown> & { clientId: string; photo: LocalPhoto } }
);
export type Job = Base & (PhotoJob
  | { kind: "rec-open"; clientId: string; body: Record<string, unknown> }
  | { kind: "rec-chunk"; clientId: string; seq: number }
  | { kind: "rec-close"; clientId: string; body: Record<string, unknown> }
);
type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type NewJob = DistOmit<Job, "id" | "tries" | "at">;
type Failure = { dead: string };
type Queue = {
  scope: AccountScope; timer: number; flushing?: Promise<void>; again: boolean; paused: boolean;
  results: Map<string, unknown>; waiters: Map<string, (value: unknown) => void>;
};
const empty = () => ({ pending: 0, dead: 0, running: false, lastError: "", jobs: [] as Job[] });
export const sync = reactive(empty());
let queue: Queue | null = null;

watch(gatePaused, (paused) => {
  if (paused && queue) clearTimeout(queue.timer);
}, { flush: "sync" });

watch(accountScope, (scope) => {
  if (queue) {
    clearTimeout(queue.timer);
    for (const done of queue.waiters.values()) done(null);
  }
  queue = scope?.roleId != null ? { scope, timer: 0, again: false, paused: false, results: new Map(), waiters: new Map() } : null;
  Object.assign(sync, empty());
}, { flush: "sync" });

export const photoBlobKey = (id: string) => `photo/${id}`;
export const chunkBlobKey = (id: string, seq: number) => `rec/${id}/${seq}`;

async function refresh(q: Queue) {
  const jobs = await q.scope.store.jobs.all<Job>();
  if (queue !== q) return;
  sync.jobs = jobs;
  sync.dead = jobs.filter((j) => j.dead).length;
  sync.pending = jobs.length - sync.dead;
}

export async function enqueue(x: NewJob, blob?: { key: string; data: Blob }, scope = requireAccountScope()) {
  // Vue 的表单数据可能是代理，转为普通对象后再与文件一起落盘。
  const j = JSON.parse(JSON.stringify({ ...x, id: jobId(), tries: 0, at: new Date().toISOString() })) as Job;
  await scope.store.jobs.put(j, blob);
  if (queue?.scope === scope) {
    await refresh(queue);
    void flush();
  }
  return j.id;
}

const MAX_RENEWALS = 2;
const photosOf = (j: PhotoJob) => j.kind === "checkin" ? j.body.photos : [j.body.photo];

async function runPhoto(j: Job & PhotoJob, scope: AccountScope, signal: AbortSignal) {
  const target = j.kind === "checkin" ? { purpose: "checkin" as const, store: j.body.store }
    : { purpose: "store_report" as const, reportClientId: j.body.clientId };
  const photos = photosOf(j);
  const invalidate = async () => {
    if ((j.renewals ?? 0) >= MAX_RENEWALS) throw new ApiError(400, "photo_retry_limit", "照片重传已达上限，请在待上传列表点“再试”，或重拍后提交");
    j.renewals = (j.renewals ?? 0) + 1;
    delete j.uploaded;
    await scope.store.jobs.put(j);
  };
  for (;;) {
    if (j.uploaded?.some((p) => p.validUntil <= Date.now())) await invalidate();
    try {
      for (const [i, p] of photos.entries()) {
        if (j.uploaded?.[i]) continue;
        const blob = await scope.store.getBlob(photoBlobKey(p.id));
        if (!blob) throw new ApiError(400, "photo_lost", "照片在手机里找不到了，请重拍");
        const uploaded = await uploadPhoto(target, blob, signal);
        (j.uploaded ??= []).push(uploaded);
        await scope.store.jobs.put(j);
      }
      const uploaded = photos.map((p, i) => ({ ...p, id: j.uploaded![i]!.uploadId }));
      return j.kind === "checkin"
        ? await apiRequest("POST", "/sales/checkins", { ...j.body, photos: uploaded }, { signal })
        : await apiRequest("POST", "/sales/store-reports", { ...j.body, photo: uploaded[0] }, { signal });
    } catch (e) {
      if (!(e instanceof ApiError) || (e.code !== "photo_ticket_expired" && !(e.status === 409 && e.code === "photo_missing"))) throw e;
      await invalidate();
    }
  }
}

async function run(j: Job, scope: AccountScope, signal: AbortSignal) {
  switch (j.kind) {
    case "checkin":
    case "store-report": return runPhoto(j, scope, signal);
    case "rec-open": return apiRequest("POST", "/sales/recordings", j.body, { signal });
    case "rec-chunk": {
      const path = `/sales/recordings/${j.clientId}/chunks/${j.seq}`;
      const blob = await scope.store.getBlob(chunkBlobKey(j.clientId, j.seq));
      if (!blob) throw new ApiError(400, "chunk_lost", "录音块在手机里找不到了");
      return apiRequest("PUT", path, blob, { signal });
    }
    case "rec-close": return apiRequest("POST", `/sales/recordings/${j.clientId}/close`, j.body, { signal });
  }
}

const blobKeys = (j: Job) => j.kind === "checkin" || j.kind === "store-report" ? photosOf(j).map((p) => photoBlobKey(p.id))
  : j.kind === "rec-chunk" ? [chunkBlobKey(j.clientId, j.seq)] : [];
const BACKOFF = [3, 10, 30, 60, 120, 300];

function retryLater(q: Queue, tries: number, message: string) {
  if (queue !== q || gatePaused.value) return;
  sync.lastError = message;
  q.timer = window.setTimeout(() => void flush(), BACKOFF[Math.min(tries - 1, BACKOFF.length - 1)]! * 1000);
}

async function send(q: Queue): Promise<boolean> {
  const { scope } = q;
  const jobs = (await scope.store.jobs.all<Job>()).filter((j) => !j.dead);
  if (q.paused || gatePaused.value || !jobs.length || !navigator.onLine) return false;
  if (!navigator.locks) {
    if (queue === q) sync.lastError = "此浏览器无法安全同步离线数据，请使用支持 Web Locks 的新版浏览器打开";
    return true;
  }
  await verifyAccount(scope);
  for (const j of jobs) {
    if (scope.signal.aborted || q.paused || gatePaused.value) break;
    let result: unknown;
    try {
      result = await withTimeout(scope, j.kind === "rec-close" ? 180_000 : 45_000, (signal) => run(j, scope, signal));
    } catch (e) {
      if (scope.signal.aborted) return true;
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 407) throw e;
      const retry = status === 0 || status >= 500 || status === 408 || status === 429 || (e instanceof ApiError && status === 409 && e.code === "chunks_missing");
      const message = status ? (e as Error).message : "连不上服务器，稍后重试";
      if (retry) {
        ++j.tries;
        await scope.store.jobs.put(j);
        retryLater(q, j.tries, `${j.label}：${message}`);
        return true;
      }
      j.dead = message;
      await scope.store.jobs.put(j);
      if (queue === q) finish(q, j.id, { dead: message });
      continue;
    }
    await scope.store.jobs.remove(j.id, blobKeys(j));
    if (queue === q) {
      sync.lastError = "";
      finish(q, j.id, result);
      await refresh(q);
    }
  }
  return false;
}

function finish(q: Queue, id: string, result: unknown) {
  const done = q.waiters.get(id);
  if (done) done(result);
  else {
    q.results.set(id, result);
    window.setTimeout(() => q.results.delete(id), 1000);
  }
}

/** 退出确认期间停发新条目，已开始的单条请求正常收尾。 */
export function pauseSync() {
  const q = queue;
  if (q) { q.paused = true; clearTimeout(q.timer); }
  return () => {
    if (q && queue === q && q.paused) { q.paused = false; void flush(); }
  };
}

export function flush(): Promise<void> {
  const q = queue;
  if (!q || q.paused || gatePaused.value) return Promise.resolve();
  if (q.flushing) { q.again = true; return q.flushing; }
  clearTimeout(q.timer);
  sync.running = true;
  return q.flushing = (async () => {
    let stuck = false;
    try {
      do {
        q.again = false;
        stuck = await withSessionLock(() => send(q), q.scope.signal);
      } while (queue === q && q.again && !stuck);
    } catch (e) {
      stuck = true;
      if (e instanceof ApiError && e.status === 407) {
        gatePaused.value = true;
        if (queue === q) sync.lastError = GATE_MESSAGE;
      } else retryLater(q, 1, "暂时无法同步，稍后重试");
    } finally {
      if (queue === q) {
        try { await refresh(q); } catch { if (queue === q) sync.lastError = "无法读取本机待上传数据"; }
        if (queue === q) sync.running = false;
      }
      q.flushing = undefined;
      if (queue === q && q.again && !stuck) void flush();
    }
  })();
}

export function retrySync() {
  gatePaused.value = false;
  return flush();
}

export function waitFor<T>(id: string, ms: number, scope = requireAccountScope()): Promise<T | Failure | null> {
  const q = queue;
  if (!q || q.scope !== scope) return Promise.resolve(null);
  if (q.results.has(id)) {
    const result = q.results.get(id);
    q.results.delete(id);
    return Promise.resolve(result as T | Failure);
  }
  return new Promise((resolve) => {
    const t = window.setTimeout(() => { q.waiters.delete(id); resolve(null); }, ms);
    q.waiters.set(id, (value) => { clearTimeout(t); q.waiters.delete(id); resolve(value as T | Failure | null); });
  });
}

export async function discard(id: string) {
  const q = queue;
  if (!q) return;
  const j = (await q.scope.store.jobs.all<Job>()).find((x) => x.id === id && x.dead);
  if (!j) return;
  await q.scope.store.jobs.remove(id, blobKeys(j));
  await refresh(q);
}

export async function revive(id: string) {
  const q = queue;
  if (!q) return;
  const j = (await q.scope.store.jobs.all<Job>()).find((x) => x.id === id && x.dead);
  if (!j || q !== queue) return;
  delete j.dead;
  j.tries = 0;
  if (j.kind === "checkin" || j.kind === "store-report") {
    delete j.renewals;
  }
  await q.scope.store.jobs.put(j);
  await refresh(q);
  void retrySync();
}

let started = false;
export function startSync() {
  if (!started) {
    started = true;
    platform.net.onChange(() => { if (platform.net.online()) void flush(); });
    platform.net.onForeground(() => void flush());
  }
  void flush();
  if (!gatePaused.value) void platform.auth.syncClock().catch(() => {});
}
