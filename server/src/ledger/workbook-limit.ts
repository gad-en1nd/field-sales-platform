import { inflateRawSync } from "node:zlib";

export const LEDGER_FILE_LIMIT = 10 * 1024 * 1024;
export const LEDGER_EXPANDED_LIMIT = 48 * 1024 * 1024;
export const LEDGER_ROW_LIMIT = 30_000;
export const LEDGER_COLUMN_LIMIT = 128;

const EOCD = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const ZIP_LIMIT_ERROR = "工作簿格式无效或超过解压上限";

/** 先验证 ZIP 实际解压量，再把原始工作簿交给 SheetJS。仅接受标准单卷 XLSX。 */
export function checkWorkbookZip(b: Buffer, expandedLimit = LEDGER_EXPANDED_LIMIT) {
  const end = b.lastIndexOf(EOCD);
  const fail = () => { throw new Error(ZIP_LIMIT_ERROR); };
  if (end < 0 || end + 22 > b.length || end + 22 + b.readUInt16LE(end + 20) !== b.length) fail();
  if (b.readUInt32LE(end + 4) !== 0) fail();
  const count = b.readUInt16LE(end + 10), start = b.readUInt32LE(end + 16);
  if (count < 1 || count > 256 || b.readUInt16LE(end + 8) !== count || start + b.readUInt32LE(end + 12) !== end) fail();
  let at = start, expanded = 0;
  let hasWorkbook = false;
  function checkExtra(from: number, length: number) {
    const to = from + length;
    for (let i = from; i < to;) {
      if (i + 4 > to || b.readUInt16LE(i) === 1) fail(); // 不接受 ZIP64 长度覆盖
      i += 4 + b.readUInt16LE(i + 2);
      if (i > to) fail();
    }
  }
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || b.readUInt32LE(at) !== 0x02014b50) fail();
    const flags = b.readUInt16LE(at + 8), method = b.readUInt16LE(at + 10);
    const packed = b.readUInt32LE(at + 20), size = b.readUInt32LE(at + 24);
    const nameLen = b.readUInt16LE(at + 28), extraLen = b.readUInt16LE(at + 30), commentLen = b.readUInt16LE(at + 32);
    const local = b.readUInt32LE(at + 42), next = at + 46 + nameLen + extraLen + commentLen;
    if (next > end || flags & ~0x080e || (method !== 0 && method !== 8) || local + 30 > start) fail();
    if (b.readUInt32LE(local) !== 0x04034b50 || b.readUInt16LE(local + 6) !== flags || b.readUInt16LE(local + 8) !== method
      || b.readUInt16LE(local + 26) !== nameLen) fail();
    const localExtra = b.readUInt16LE(local + 28), data = local + 30 + nameLen + localExtra;
    const name = b.subarray(at + 46, at + 46 + nameLen);
    if (data + packed > start || !name.equals(b.subarray(local + 30, local + 30 + nameLen))) fail();
    checkExtra(at + 46 + nameLen, extraLen);
    checkExtra(local + 30 + nameLen, localExtra);
    if (!(flags & 8) || method === 0) {
      if (b.readUInt32LE(local + 18) !== packed || b.readUInt32LE(local + 22) !== size) fail();
    } else {
      const localSize = b.readUInt32LE(local + 22);
      if (localSize !== 0 && localSize !== size) fail();
    }
    expanded += size;
    if (expanded > expandedLimit) fail();
    if (method === 8) {
      const out = inflateRawSync(b.subarray(data, data + packed), { maxOutputLength: Math.max(size, 1), info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
      if (out.buffer.length !== size || out.engine.bytesWritten !== packed) fail();
    } else if (packed !== size) fail();
    if (name.toString() === "xl/workbook.xml") hasWorkbook = true;
    at = next;
  }
  if (at !== end || !hasWorkbook) fail();
}
