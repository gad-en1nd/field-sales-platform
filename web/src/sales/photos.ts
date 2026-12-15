import { apiRequest, ApiError } from "@/api/client";
import { platform } from "@/adapters/web";

type Target = { purpose: "checkin"; store: string } | { purpose: "store_report"; reportClientId: string };
type Ticket = { uploadId: string; url: string; headers: Record<string, string>; expiresAt: string };
export type UploadedPhoto = { uploadId: string; validUntil: number };
export type LocalPhoto = { id: string; takenAt: string | null; source: "live" | "picker"; size: number };

async function contentType(blob: Blob) {
  const b = new Uint8Array(await blob.slice(0, 512).arrayBuffer());
  const text = (i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && text(1, 3) === "PNG") return "image/png";
  if (text(0, 4) === "RIFF" && text(8, 4) === "WEBP") return "image/webp";
  if (b.length >= 16 && text(4, 4) === "ftyp") {
    const brand = /^(heic|heix|hevc|hevx|heim|heis|hevm|hevs)$/;
    if (brand.test(text(8, 4))) return "image/heic";
    const end = Math.min(new DataView(b.buffer).getUint32(0), b.length);
    for (let i = 16; i + 4 <= end; i += 4) if (brand.test(text(i, 4))) return "image/heic";
  }
  throw new ApiError(400, "photo_format", "请选择 JPEG、PNG、WebP 或 HEIC 照片");
}

export async function uploadPhoto(target: Target, blob: Blob, signal: AbortSignal): Promise<UploadedPhoto> {
  const type = await contentType(blob);
  const issuedAfter = Date.now();
  const ticket = await apiRequest<Ticket>("POST", "/sales/uploads", { kind: "photo", ...target, contentType: type }, { signal });
  const skew = platform.auth.clockSkewMs();
  const validUntil = Math.min(Date.parse(ticket.expiresAt) + (skew ?? 0), issuedAfter + 15 * 60_000);
  if (validUntil <= Date.now()) throw new ApiError(409, "photo_ticket_expired", "照片上传许可已过期");
  const status = await platform.net.put(ticket.url, ticket.headers, blob, signal);
  if (status < 200 || status >= 300) {
    // OSS 403 是签名失败或过期。403/409 的 PUT 都用新票据重传，且受同一上限限制。
    const code = status === 403 || status === 409 ? "photo_ticket_expired" : "photo_put_failed";
    throw new ApiError(status, code, `照片上传失败（${status}）`);
  }
  return { uploadId: ticket.uploadId, validUntil };
}
