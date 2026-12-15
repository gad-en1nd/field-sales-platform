// 平台适配层的接口：销售端页面只调这里的 platform.*；
// 网页版实现在 adapters/web/，以后小程序（uni-app）实现放 adapters/wx/，换实现不动页面里的业务逻辑。
// 坐标换算、距离、复核预判、清单规则这些不随平台变的，放在 shared/。

/** 一次定位（GCJ-02）。raw 是平台原值，留档复核用；rawCrs 说明原值的坐标系，防止重复换算 */
export type Fix = {
  lng: number; lat: number; rawLng: number; rawLat: number; rawCrs: "wgs84" | "gcj02";
  accuracy: number | null; samples: number; at: string;
};
export type FixFailure = "denied" | "unavailable" | "timeout" | "insecure";
export type FixResult = { fix: Fix | null; failure?: FixFailure; message?: string };

export interface Geo {
  /** 持续定位最多 maxMs，取精度最好的一次；够准（≤ goodEnough 米）提前结束 */
  bestFix(o: { maxMs: number; goodEnough: number; onProgress?: (accuracy: number) => void; signal?: AbortSignal }): Promise<FixResult>;
  /** 最近一次拿到的位置（地图上的“我在这”） */
  last(): Fix | null;
}

/** 门头照：默认压到长边约 1600、JPEG。keepOriginal 保留系统相机原件。live = 页面内取景（拍摄时间可信）；picker = 系统相机或相册（拍摄时间取 EXIF，取不到为 null） */
export type Photo = { blob: Blob; width: number; height: number; shotAt: string | null; source: "live" | "picker" };
export interface Camera {
  /** 用户取消返回 null */
  capture(o: { maxEdge: number; quality: number; keepOriginal?: boolean; signal?: AbortSignal }): Promise<Photo | null>;
}

export type StopReason = "user" | "max" | "hidden" | "interrupted" | "error";
export type RecHandlers = {
  /** 每 chunkMs 一块（MediaRecorder 分片，只有第一块带文件头，单独一块放不出来） */
  onChunk(seq: number, data: Blob): void;
  onTick?(sec: number): void;
  onStop(reason: StopReason, durationS: number, chunks: number): void;
};
export interface Recorder {
  supported(): { ok: boolean; mime: string | null; why?: string };
  /** 开始录；同时只能录一段。拿不到麦克风抛错（message 给人看） */
  start(o: { chunkMs: number; maxMin: number; bitrate: number }, h: RecHandlers): Promise<{ mime: string }>;
  stop(reason?: StopReason): void;
  active(): boolean;
}

/** 本机存储：发件箱、照片和录音块、缓存。网页版是 IndexedDB，小程序以后用 storage + 文件系统 */
export interface LocalStore {
  get<T>(key: string): Promise<T | null>;
  set(key: string, v: unknown): Promise<void>;
  getBlob(key: string): Promise<Blob | null>;
  /** 发件箱的条目，按 id 顺序 */
  jobs: { all<T extends { id: string }>(): Promise<T[]>; put(j: { id: string }, blob?: { key: string; data: Blob }): Promise<void>; remove(id: string, blobKeys?: string[]): Promise<void> };
}

export interface Net {
  online(): boolean;
  onChange(fn: () => void): void;
  /** 把文件 PUT 到上传许可给的地址（OSS 签名 URL，本机开发是 /api/media/local） */
  put(url: string, headers: Record<string, string>, body: Blob, signal?: AbortSignal): Promise<number>;
  /** 屏幕常亮（录音时）；拿不到返回 false，页面提示别锁屏 */
  keepAwake(on: boolean): Promise<boolean>;
  /** 回到前台、页面要关的时候（补传、录音中断用） */
  onForeground(fn: () => void): void;
}

export interface Auth {
  /** 凭证怎么带：网页是同源 HttpOnly Cookie；小程序以后是 wx.login 换的 token 放请求头 */
  requestInit(): Pick<RequestInit, "credentials" | "headers">;
  /** 手机时钟比服务器快多少毫秒（上次联网时量的）；没量过为 null */
  clockSkewMs(): number | null;
  syncClock(): Promise<void>;
}

export interface Platform { geo: Geo; camera: Camera; recorder: Recorder; net: Net; auth: Auth }
