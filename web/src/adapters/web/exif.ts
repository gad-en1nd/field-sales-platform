/**
 * 从 JPEG 里读拍摄时间（EXIF DateTimeOriginal，没有就用 DateTime）。读不到返回 null。
 * 系统相机 / 相册给的照片用它判断是不是现场拍的；拍摄时间按手机本地时间（北京时间）记。
 */
export async function exifShotAt(file: Blob): Promise<string | null> {
  try {
    const v = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    if (v.getUint16(0) !== 0xffd8) return null;
    let p = 2;
    while (p + 4 < v.byteLength) {
      const marker = v.getUint16(p), len = v.getUint16(p + 2);
      if (marker === 0xffe1 && v.getUint32(p + 4) === 0x45786966) return readTiff(v, p + 10);
      if ((marker & 0xff00) !== 0xff00) return null;
      p += 2 + len;
    }
  } catch { /* 不是 JPEG 或读坏了 */ }
  return null;
}

function readTiff(v: DataView, t: number): string | null {
  const le = v.getUint16(t) === 0x4949;
  const u16 = (o: number) => v.getUint16(t + o, le), u32 = (o: number) => v.getUint32(t + o, le);
  const tags = (ifd: number) => {
    const out = new Map<number, number>(), n = u16(ifd);
    for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; out.set(u16(e), e); }
    return out;
  };
  const ascii = (e: number) => {
    const cnt = u32(e + 4), off = cnt > 4 ? u32(e + 8) : e + 8;
    let s = "";
    for (let i = 0; i < cnt - 1; i++) s += String.fromCharCode(v.getUint8(t + off + i));
    return s;
  };
  const ifd0 = tags(u32(4));
  const exifPtr = ifd0.get(0x8769);
  const exif = exifPtr != null ? tags(u32(exifPtr + 8)) : new Map<number, number>();
  const e = exif.get(0x9003) ?? ifd0.get(0x0132);
  if (e == null) return null;
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(ascii(e));
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+08:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
