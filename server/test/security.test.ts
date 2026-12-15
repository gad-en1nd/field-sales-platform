import { createHmac, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { audit } from "../src/access/audit.ts";
import { buildApp } from "../src/app.ts";
import type { Db } from "../src/db/client.ts";
import {
  appUser, auditLog, authPassword, change, checkin, checkinEdit, city, customer, customerMonth, customerStore, district, districtOwner,
  importBatch, ledgerLine, ledgerPeriod, monthUpdate, photo, photoUpload, recording, salesperson, signal, store, storeMonth, userRole,
} from "../src/db/schema/index.ts";
import { importCities } from "../src/import/cities.ts";
import { crossCityLinks } from "../src/import/check-cross-city-links.ts";
import { inBoundary } from "../src/domain/checkin.ts";
import { mondayAt, ymd } from "../src/domain/week.ts";
import { runRetention } from "../src/jobs/retention.ts";
import { checkWorkbookZip, LEDGER_FILE_LIMIT, LEDGER_ROW_LIMIT } from "../src/ledger/workbook-limit.ts";
import { RECORDING_ACTIVE_PER_USER, RECORDING_CHUNK_BYTES, RECORDING_IDLE_MS, RECORDING_MAX_BYTES, RECORDING_SPOOL_BYTES, cleanAbandonedRecordings } from "../src/media/audio.ts";
import { cleanUnclaimedUploads, PHOTO_LIMIT } from "../src/media/photo-upload.ts";
import { localStore, mediaEnvironment, ossStore, setMediaStore } from "../src/media/store.ts";
import { setAmapFetcher } from "../src/routes/monthly.ts";
import { HEADERS } from "../src/ledger/format.ts";
import { freshDb, login, PHONE } from "./helpers.ts";

type Session = Awaited<ReturnType<typeof login>>;
type City = typeof city.$inferSelect;
type Shop = typeof store.$inferSelect;
type Person = { id: number; code: string; userId: number; roleId: number };
type Upload = { uploadId: string; key: string; url: string; headers: Record<string, string> };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB0gAAAAASUVORK5CYII=", "base64");
const day = 86400_000;
let db: Db, pool: { end(): Promise<void> }, app: ReturnType<typeof buildApp>, ms: ReturnType<typeof localStore>;
let root: string, password: string, sl: City, other: City, east: typeof district.$inferSelect, west: typeof district.$inferSelect, example: Shop;
let outgoing: Person, incoming: Person;
let a: Session, b: Session, spare: Session, ops: Session, cross: Session, hq: Session;
let crossStore: Shop;

async function person(name: string, phone: string): Promise<Person> {
  const [p] = await db.select({ id: salesperson.id, code: salesperson.code, userId: userRole.userId, roleId: userRole.id }).from(salesperson)
    .innerJoin(userRole, eq(userRole.salespersonId, salesperson.id)).innerJoin(appUser, eq(appUser.id, userRole.userId))
    .where(and(eq(salesperson.name, name), eq(appUser.phone, phone)));
  return p!;
}
async function extraUser(phone: string, name: string, role: "sales" | "city_ops", cityId: number, spId?: number) {
  const [u] = await db.insert(appUser).values({ code: "SEC-" + phone, phone, name, isTest: true }).returning();
  const [pw] = await db.select().from(authPassword).limit(1);
  await db.insert(authPassword).values({ userId: u!.id, passwordHash: pw!.passwordHash, mustChange: false });
  await db.insert(userRole).values({ userId: u!.id, role, cityId, salespersonId: spId });
  return login(app, phone, password);
}
async function shop(name: string, c = sl, districtId: number | null = east.id, status = "在营") {
  const [row] = await db.insert(store).values({
    code: "SEC-S-" + randomUUID(), cityId: c.id, districtId, name, lng: example.lng, lat: example.lat, status,
    source: "amap", firstSeenMonth: "2025-01", lastSeenMonth: "2025-01", createdAt: new Date(Date.now() - 2 * day),
  }).returning();
  return row!;
}
async function visit(s: Shop, p: Person, time: Date, more: Partial<typeof checkin.$inferInsert> = {}) {
  const [row] = await db.insert(checkin).values({
    code: "SEC-K-" + randomUUID(), clientId: randomUUID(), storeId: s.id, userId: p.userId, salespersonId: p.id,
    deviceTime: time, result: "follow", answers: { contact_name: "合成称呼", contact: "synthetic-wechat", need: ["价格"], other: "未授权字段" }, ...more,
  }).returning();
  return row!;
}
async function attachment(k: typeof checkin.$inferSelect, when = new Date(), extendExpiry = false) {
  const key = `photo/${mediaEnvironment()}/SL/${randomUUID()}.png`;
  await ms.put(key, PNG, "image/png");
  const [p] = await db.insert(photo).values({ checkinId: k.id, objectKey: key, takenAt: when, createdAt: when, expiresOn: ymd(when) }).returning();
  if (extendExpiry) await db.update(photo).set({ expiresOn: ymd(new Date(Date.now() + day)) }).where(eq(photo.id, p!.id));
  return p!;
}
async function audio(s: Shop, k: typeof checkin.$inferSelect, startedAt: Date, stored = true, objectKey?: string) {
  const clientId = randomUUID(), key = objectKey ?? `audio/${mediaEnvironment()}/${s.code}/${ymd(startedAt).slice(0, 7)}/${clientId}.webm`;
  if (stored) await ms.put(key, Buffer.from("合成录音"), "audio/webm");
  await db.insert(recording).values({
    clientId, storeId: s.id, salespersonId: k.salespersonId, checkinId: k.id, visitDate: ymd(startedAt), startedAt,
    status: stored ? "已上传" : "录制中", objectKey: stored ? key : null, createdAt: startedAt, expiresOn: ymd(startedAt),
  });
  return { clientId, key };
}
const ticket = async (s: Session, target: Record<string, unknown>) => {
  const r = await s.call("POST", "/api/sales/uploads", { kind: "photo", contentType: "image/png", ...target });
  expect(r.statusCode).toBe(200);
  return r.json<Upload>();
};
const upload = (s: Session, t: Upload, bytes = PNG) =>
  app.inject({ method: "PUT", url: t.url, headers: t.headers, payload: bytes, cookies: { fo_session: s.token } });
const photoInput = (id: string) => ({ id, takenAt: new Date().toISOString(), source: "live" });
const checkPayload = (st: Shop, id: string) => ({
  clientId: randomUUID(), store: st.code, deviceTime: new Date().toISOString(), fix: null, photos: [photoInput(id)], result: "absent",
});
const reportPayload = (clientId: string, id: string, name = "合成待审核咖啡馆") => ({
  clientId, name, bizType: "coffee", deviceTime: new Date().toISOString(), photo: photoInput(id),
  fix: { lng: example.lng, lat: example.lat, rawLng: example.lng, rawLat: example.lat, rawCrs: "gcj02", accuracy: 20 },
});
const paths = {
  detail: (s: Shop) => `/api/stores/${s.code}`,
  picture: (id: number) => `/api/media/photo/${id}`,
  recording: (id: string) => `/api/media/recording/${id}`,
  fin: (c: City) => `/api/ops/data/fin?city=${c.code}`,
  audit: (c: City) => `/api/admin/audit?city=${c.code}`,
};

beforeAll(async () => {
  ({ db, pool, password } = await freshDb());
  root = mkdtempSync(join(tmpdir(), "fieldops-security-"));
  vi.stubEnv("LEDGER_UPLOAD_DIR", join(root, "ledger"));
  vi.stubEnv("SPOOL_DIR", join(root, "spool"));
  ms = localStore(join(root, "media"), "test-secret");
  setMediaStore(ms);
  app = buildApp(db);
  [sl] = (await db.select().from(city).where(eq(city.code, "SL"))) as [City];
  [other] = (await db.insert(city).values({ code: "ZZ", name: "合成城", adcode: "999000", status: "试运行" }).returning()) as [City];
  await importCities(db);
  [east] = (await db.select().from(district).where(eq(district.name, "示例东区"))) as [typeof district.$inferSelect];
  [west] = (await db.select().from(district).where(eq(district.name, "示例西区"))) as [typeof district.$inferSelect];
  const candidates = await db.select().from(store).where(and(eq(store.districtId, east.id), eq(store.status, "在营"))).limit(60);
  example = candidates.find((s) => inBoundary([s.lng, s.lat], east.boundary))!;
  expect(example).toBeDefined();
  crossStore = await shop("合成异城门店", other, null);
  const [third] = await db.insert(salesperson).values({ code: "SL-P-SEC", cityId: sl.id, name: "合成其他销售" }).returning();
  a = await login(app, PHONE["测试·销售甲"]!, password);
  b = await login(app, PHONE["测试·直管"]!, password);
  ops = await login(app, PHONE["测试·城市运营"]!, password);
  hq = await login(app, PHONE["测试·总部管理员"]!, password);
  spare = await extraUser("10000000981", "合成其他销售", "sales", sl.id, third!.id);
  cross = await extraUser("10000000982", "合成异城运营", "city_ops", other.id);
  outgoing = await person("销售甲", PHONE["测试·销售甲"]!);
  incoming = await person("总部直管", PHONE["测试·直管"]!);
});

afterAll(async () => {
  setAmapFetcher(undefined);
  setMediaStore(null);
  await app?.close();
  await pool?.end();
  vi.unstubAllEnvs();
  if (root) rmSync(root, { recursive: true, force: true });
});

it("照片票据绑定账号、身份、用途和目标，文件头与大小合格才原子消费", async () => {
  const st = await shop("照片绑定"), second = await shop("照片用途目标");
  const t = await ticket(a, { purpose: "checkin", store: st.code });
  expect(t.headers["x-oss-forbid-overwrite"]).toBe("true");
  expect(t.key).toContain(`photo/${mediaEnvironment()}/SL/${t.uploadId}`);
  expect((await upload(a, t)).statusCode).toBe(200);
  expect((await upload(a, t)).statusCode).toBe(409);
  expect((await a.call("POST", "/api/sales/checkins", checkPayload(second, t.uploadId))).statusCode).toBe(409);
  const wrongPurpose = await a.call("POST", "/api/sales/store-reports", reportPayload(randomUUID(), t.uploadId));
  expect(wrongPurpose.statusCode, wrongPurpose.body).toBe(409);
  const rId = randomUUID();
  const report = await ticket(a, { purpose: "store_report", reportClientId: rId });
  expect((await upload(a, report)).statusCode).toBe(200);
  expect((await spare.call("POST", "/api/sales/store-reports", reportPayload(rId, report.uploadId))).statusCode).toBe(409);
  const valid = checkPayload(st, t.uploadId);
  const [first, secondUse] = await Promise.all([
    a.call("POST", "/api/sales/checkins", valid), a.call("POST", "/api/sales/checkins", { ...valid, clientId: randomUUID() }),
  ]);
  expect([first.statusCode, secondUse.statusCode].sort()).toEqual([200, 409]);
  const [stored] = await db.select().from(photo).where(eq(photo.objectKey, t.key));
  expect(stored?.sizeBytes).toBe(PNG.length);
  for (const bytes of [Buffer.from("plain synthetic text"), PNG]) {
    const invalid = await ticket(a, { purpose: "checkin", store: st.code });
    expect((await upload(a, invalid, bytes)).statusCode).toBe(200);
    if (bytes === PNG) truncateSync(ms.path(invalid.key), PHOTO_LIMIT + 1);
    expect((await a.call("POST", "/api/sales/checkins", checkPayload(st, invalid.uploadId))).statusCode).toBe(400);
    expect(await ms.exists(invalid.key)).toBeNull();
  }

  const signed = ossStore({ bucket: "fake", publicHost: "example.invalid", internalHost: "example.invalid", keyId: "test", keySecret: "synthetic" }).ticket(t.key, "image/png");
  const q = new URL(signed.url).searchParams;
  const expected = createHmac("sha1", "synthetic").update(`PUT\n\nimage/png\n${q.get("Expires")}\nx-oss-forbid-overwrite:true\n/fake/${t.key}`).digest("base64");
  expect(q.get("Signature")).toBe(expected);
});

it("待审核和驳回门店复用可见规则，报告幂等限原账号身份，停运后销售入口拒绝", async () => {
  const clientId = randomUUID();
  const t = await ticket(a, { purpose: "store_report", reportClientId: clientId });
  expect((await upload(a, t)).statusCode).toBe(200);
  const payload = reportPayload(clientId, t.uploadId);
  const created = await a.call("POST", "/api/sales/store-reports", payload);
  expect(created.statusCode, created.body).toBe(200);
  const res = created.json();
  const [s] = await db.select().from(store).where(eq(store.code, res.store));
  const nearby = `/api/sales/nearby?lng=${s!.lng}&lat=${s!.lat}&name=${encodeURIComponent(payload.name)}`;
  expect((await a.call("GET", nearby)).json().similar).toEqual(expect.arrayContaining([expect.objectContaining({ code: s!.code })]));
  expect((await spare.call("GET", nearby)).json().similar).toEqual([]);
  expect((await spare.call("GET", paths.detail(s!))).statusCode).toBe(404);
  const rec = { clientId: randomUUID(), store: s!.code, startedAt: new Date().toISOString(), mime: "audio/webm" };
  expect((await spare.call("POST", "/api/sales/recordings", rec)).statusCode).toBe(404);
  expect((await a.call("POST", "/api/sales/recordings", rec)).statusCode).toBe(200);
  expect((await a.call("POST", `/api/sales/recordings/${rec.clientId}/close`, { chunks: 0, durationS: 0, reason: "user" })).statusCode).toBe(200);
  const [p] = await db.select().from(photo).where(eq(photo.objectKey, t.key));
  expect((await spare.call("GET", paths.picture(p!.id))).statusCode).toBe(404);
  expect((await ops.call("GET", paths.picture(p!.id))).statusCode).toBe(302);
  expect((await a.call("POST", "/api/sales/store-reports", payload)).json()).toMatchObject({ store: res.store, report: res.report, duplicate: true });
  const conflict = await spare.call("POST", "/api/sales/store-reports", payload);
  expect(conflict.statusCode).toBe(409);
  expect(conflict.json()).toEqual({ error: "conflict", message: "这条上报编号已被占用" });
  expect((await ops.call("POST", `/api/ops/store-reports/${res.report}/reject`, {})).statusCode).toBe(200);
  expect((await spare.call("GET", paths.detail(s!))).statusCode).toBe(404);
  expect((await a.call("GET", paths.detail(s!))).statusCode).toBe(200);
  await db.update(city).set({ status: "未上线" }).where(eq(city.id, sl.id));
  try {
    expect((await a.call("GET", "/api/sales/records")).statusCode).toBe(403);
    expect((await a.call("GET", paths.picture(p!.id))).statusCode).toBe(404);
  } finally {
    await db.update(city).set({ status: sl.status }).where(eq(city.id, sl.id));
  }
});

const headers = Object.values(HEADERS);
function workbook(accounts: string[], { amount = 270, hugeRow = false } = {}) {
  const sheet = XLSX.utils.aoa_to_sheet([headers, ...accounts.map((acc, i) =>
    [acc, "订单", String(i + 1), "示例市示例东区", "现金", "合成账本客户", "2025-10-12", "奶制品", "牛奶", "合成牛奶", "箱", 2, 135, amount, 10, 5])]);
  if (hugeRow) XLSX.utils.sheet_add_aoa(sheet, [["行数超限"]], { origin: `A${LEDGER_ROW_LIMIT + 3}` });
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "账单");
  return (XLSX.write(book, { type: "buffer", bookType: "xlsx", compression: true }) as Buffer).toString("base64");
}
const ledgerRoute = "/api/ops/month-update/ledger";
const ledgerPayload = (base64: string) => ({ city: sl.code, fileName: "../2025年10月_报表.xlsx", base64 });

it("实际账套归并后校验，拒绝混合未知异城账套，接受示例并仅替换本城账本及信号", async () => {
  const [foreignCustomer] = await db.insert(customer).values({ code: "ZZ-C-LEDGER", cityId: other.id, shipCity: "合成城市", canonicalName: "异城账本客户", kind: "终端" }).returning();
  const [foreignBatch] = await db.insert(importBatch).values({ month: "2025-10", ledgerAccount: other.name, fileName: "合成城.xlsx", fileSha256: "foreign", status: "完成" }).returning();
  await db.insert(ledgerLine).values({
    batchId: foreignBatch!.id, customerId: foreignCustomer!.id, ledgerAccount: other.name, rawCustomerName: "异城账本客户", shipCity: "合成城市",
    date: "2025-10-12", productName: "合成牛奶", category: "奶制品", amount: 900,
  });
  await db.insert(signal).values({ customerId: foreignCustomer!.id, month: "2025-10", kind: "断档", reason: "应保留" });
  const working = join(root, "ledger", mediaEnvironment(), sl.code);
  const [muCount] = await db.select({ n: sql<number>`count(*)::int` }).from(monthUpdate);
  for (const accounts of [[other.name], ["未知账套"], ["示例", other.name]]) {
    const resp = await ops.call("POST", ledgerRoute, ledgerPayload(workbook(accounts)));
    expect(resp.statusCode).toBe(400);
    expect(resp.json()).toMatchObject({ message: "对账单账套必须全部属于所选城市", requestId: expect.any(String) });
  }
  expect(existsSync(working)).toBe(false);
  expect(await db.select({ n: sql<number>`count(*)::int` }).from(monthUpdate)).toEqual([muCount]);
  expect((await cross.call("POST", ledgerRoute, ledgerPayload(workbook(["示例"])))).statusCode).toBe(403);
  expect((await ops.call("POST", ledgerRoute, ledgerPayload(workbook(["示范"])))).json()).toMatchObject({ ok: true, rows: 1 });
  expect((await ops.call("POST", ledgerRoute, ledgerPayload(workbook(["示例"], { amount: 510 })))).json()).toMatchObject({ ok: true, rows: 1 });
  const stored = readdirSync(working);
  expect(stored).toHaveLength(2);
  expect(stored.every((name) => /^\d+-[\da-f-]{36}\.xlsx$/.test(name))).toBe(true);
  expect(await db.select({ n: ledgerLine.amount }).from(ledgerLine).where(eq(ledgerLine.ledgerAccount, "示例"))).toEqual([{ n: 510 }]);
  expect(await db.select({ n: ledgerLine.amount }).from(ledgerLine).where(eq(ledgerLine.batchId, foreignBatch!.id))).toEqual([{ n: 900 }]);
  expect(await db.select({ reason: signal.reason }).from(signal).where(eq(signal.customerId, foreignCustomer!.id))).toEqual([{ reason: "应保留" }]);
  expect((await db.select().from(customer).where(eq(customer.id, foreignCustomer!.id)))[0]).toEqual(foreignCustomer);
});

it("新客户确认检查三方同城和门店状态，财务和门店过滤历史跨城关系", async () => {
  const local = await shop("同城客户门店");
  const pending = await shop("待审不可匹配", sl, east.id, "待审核");
  const [cu] = await db.select().from(customer).where(eq(customer.canonicalName, "合成账本客户"));
  const [mu] = await db.select().from(monthUpdate).where(eq(monthUpdate.cityId, sl.id));
  const [ch] = await db.select().from(change).where(and(eq(change.monthUpdateId, mu!.id), eq(change.customerId, cu!.id)));
  const route = `/api/ops/changes/${ch!.id}/confirm`;
  const [foreign] = await db.select().from(customer).where(eq(customer.code, "ZZ-C-LEDGER"));
  const [wrongCu] = await db.insert(change).values({ monthUpdateId: mu!.id, kind: "新客户", customerId: foreign!.id, confirmStatus: "待确认" }).returning();
  expect((await ops.call("POST", `/api/ops/changes/${wrongCu!.id}/confirm`, { store: local.code })).statusCode).toBe(400);
  for (const s of [crossStore, pending]) expect((await ops.call("POST", route, { store: s.code })).statusCode).toBe(400);
  expect(await db.select().from(customerStore).where(eq(customerStore.customerId, cu!.id))).toEqual([]);
  await db.insert(customerStore).values({ customerId: cu!.id, storeId: crossStore.id, verdict: "已匹配", judgedBy: "人工", judgedAt: new Date() });
  const [legacy] = await crossCityLinks(db);
  expect(legacy).toMatchObject({ customerCode: cu!.code, storeCode: crossStore.code });
  expect(Object.keys(legacy!).sort()).toEqual(["customerCode", "linkId", "storeCode"]);
  await db.insert(ledgerPeriod).values({ cityId: other.id, periodEnd: "2025-10-31" });
  expect((await cross.call("GET", paths.detail(crossStore))).json().ledger).toBeNull();
  const filtered = (await ops.call("GET", paths.fin(sl))).json();
  expect(filtered.rows.find((r: { key: string }) => r.key === cu!.code)).toMatchObject({ store: null, match: null });
  expect((await ops.call("POST", route, { store: local.code })).statusCode).toBe(200);
  expect((await ops.call("GET", paths.fin(sl))).json().rows[0].store.code).toBe(local.code);
  expect((await a.call("GET", paths.fin(sl))).json().rows[0]).toMatchObject({ amt: 510, cat: [510, 0, 0, 0] });
  expect((await a.call("GET", paths.fin(other))).statusCode).toBe(403);
  expect((await hq.call("GET", paths.fin(other))).statusCode).toBe(200);
  expect((await a.call("GET", paths.detail(local))).json().ledger.mix.milk).toBe(510);
});

it("同一操作者跨城日志分开，旧记录限总部，写入和返回均剔除凭证与联系方式", async () => {
  const [who] = await db.select({ id: appUser.id }).from(appUser).where(eq(appUser.phone, PHONE["测试·城市运营"]!));
  const [role] = await db.select().from(userRole).where(eq(userRole.userId, who!.id));
  const actor = { userId: who!.id, roleId: role!.id };
  const s = await shop("本城审计门店");
  const k = await visit(s, outgoing, new Date());
  const secret = "should-be-absent";
  const note = "回访 10000000999";
  await audit(db, actor, { table: "checkin", rowId: k.id, action: "update", note,
    after: { result: "follow", note, answers: { contact: secret }, password: secret, arbitrary: secret } });
  await audit(db, actor, { table: "store", rowId: crossStore.id, action: "update", after: { status: "疑似关店", nested: { session: secret } } });
  await db.insert(auditLog).values({ actorUserId: who!.id, tableName: "checkin", rowId: "legacy", action: "update", after: { result: "absent", answers: { contact: secret } } });
  const [persisted] = await db.select().from(auditLog).where(and(eq(auditLog.tableName, "checkin"), eq(auditLog.rowId, String(k.id))));
  expect(persisted).toMatchObject({ cityId: sl.id, after: { result: "follow", note: "回访 ****" }, note: "回访 ****" });
  expect(JSON.stringify(persisted)).not.toContain(secret);
  const [own, otherCity, all] = await Promise.all([ops.call("GET", paths.audit(sl)), cross.call("GET", paths.audit(other)), hq.call("GET", paths.audit(sl))]);
  expect(own.json()).toEqual(expect.arrayContaining([expect.objectContaining({ table: "checkin", rowId: String(k.id), cityId: sl.id })]));
  expect(own.json().some((r: { cityId: number }) => r.cityId !== sl.id)).toBe(false);
  expect(otherCity.json()).toEqual(expect.arrayContaining([expect.objectContaining({ table: "store", rowId: String(crossStore.id), cityId: other.id })]));
  expect(all.json()).toEqual(expect.arrayContaining([expect.objectContaining({ rowId: "legacy", after: { result: "absent" } })]));
  expect(all.body).not.toContain(secret);
});

it("门店电话默认只显示末四位，完整号码按详情权限、账户限频并审计", async () => {
  const s = await shop("合成电话门店"), tel = "0000-80001234 / 10000005678";
  await db.insert(storeMonth).values({ storeId: s.id, month: ymd(new Date()).slice(0, 7), name: s.name, tel, collectedOn: ymd(new Date()) });
  for (const u of [a, ops, hq]) expect((await u.call("GET", paths.detail(s))).json().snapshot.tel).toBe("****1234 / ****5678");
  expect((await a.call("GET", "/api/stores?city=SL")).body).not.toContain("80001234");
  expect((await a.call("GET", "/api/sales/search?q=" + encodeURIComponent(s.name))).body).not.toContain("80001234");
  const endpoint = paths.detail(s) + "/phone";
  expect((await cross.call("POST", endpoint)).statusCode).toBe(403);
  const replies = await Promise.all(Array.from({ length: 11 }, () => a.call("POST", endpoint)));
  expect(replies.map((r) => r.statusCode).sort()).toEqual([...Array(10).fill(200), 429]);
  expect(replies.find((r) => r.statusCode === 200)?.json()).toEqual({ phone: tel });
  const rows = await db.select().from(auditLog).where(and(eq(auditLog.tableName, "store_phone"), eq(auditLog.rowId, String(s.id))));
  expect(rows).toHaveLength(10);
  expect(rows.every((r) => r.actorUserId === outgoing.userId && r.cityId === sl.id && r.action === "read")).toBe(true);
  expect(JSON.stringify(rows)).not.toContain("80001234");
  expect((await ops.call("GET", "/api/admin/users?city=SL")).body).toContain(PHONE["测试·销售甲"]!);
});

it("电话限频计数的执行计划可按账号、实体、动作和时间走索引", async () => {
  await db.transaction(async (t) => {
    // 小型测试库可能选顺序扫描，关掉它来验证四个查询条件都能进入索引范围。
    await t.execute(sql`set local enable_seqscan = off`);
    const plan = await t.execute<{ "QUERY PLAN": string }>(sql`
      explain select count(*)::int from audit_log
      where actor_user_id = ${outgoing.userId} and table_name = 'store_phone' and action = 'read'
        and at > statement_timestamp() - interval '1 minute'`);
    expect(plan.rows.map((row) => row["QUERY PLAN"]).join("\n")).toMatch(
      /audit_actor_table_action_at_idx[\s\S]*Index Cond: .*actor_user_id = .*table_name = .*action = .*at > /,
    );
  });
});

it("越权的打卡照片、上报照片与缺失照片返回完全相同的 404", async () => {
  const st = await shop("照片签发权限");
  const picture = await attachment(await visit(st, outgoing, new Date()));
  const target = { purpose: "store_report", reportClientId: randomUUID() };
  const uploadTicket = await ticket(a, target);
  expect((await upload(a, uploadTicket)).statusCode).toBe(200);
  expect((await a.call("POST", "/api/sales/store-reports", reportPayload(target.reportClientId, uploadTicket.uploadId, "签发回归合成门店"))).statusCode).toBe(200);
  const [reportPicture] = await db.select().from(photo).where(eq(photo.objectKey, uploadTicket.key));
  const missing = await spare.call("GET", paths.picture(0));
  expect(missing.statusCode).toBe(404);
  expect(missing.json()).toEqual({ error: "not_found", message: "没有这张照片" });
  for (const id of [picture.id, reportPicture!.id]) {
    const denied = await spare.call("GET", paths.picture(id));
    expect(denied.statusCode).toBe(missing.statusCode);
    expect(denied.body).toBe(missing.body);
    expect(denied.headers.location).toBeUndefined();
    expect((await ops.call("GET", paths.picture(id))).statusCode).toBe(302);
  }
});

it("到期媒体拒绝签发，留存任务清除媒体和联系方式历史，复跑幂等", async () => {
  const s = await shop("已下线申请清除"), recent = await shop("尚未到期");
  const now = new Date(), old = new Date(now.getTime() - 400 * day), beforeMedia = new Date(now.getTime() - 91 * day);
  await db.update(store).set({ status: "下线", offlineAt: old, offlineReason: "销售报关店" }).where(eq(store.id, s.id));
  const k = await visit(s, outgoing, old), live = await visit(recent, outgoing, now);
  const pastPhoto = await attachment(k, beforeMedia), livePhoto = await attachment(live);
  const pastAudio = await audio(s, k, beforeMedia), liveAudio = await audio(recent, live, now);
  await db.insert(checkinEdit).values({ checkinId: k.id, field: "answers", oldValue: { contact: "旧值", milk: ["示例奶三"] }, newValue: { contact_name: "编辑后称呼" }, byUserId: outgoing.userId });
  const unclaimed = await ticket(a, { purpose: "checkin", store: recent.code });
  await upload(a, unclaimed);
  await db.update(photoUpload).set({ expiresAt: old }).where(eq(photoUpload.id, unclaimed.uploadId));
  expect((await ops.call("GET", paths.picture(pastPhoto.id))).statusCode).toBe(410);
  expect((await ops.call("GET", paths.recording(pastAudio.clientId))).statusCode).toBe(410);
  expect((await ops.call("GET", paths.picture(livePhoto.id))).statusCode).toBe(302);
  expect((await ops.call("GET", paths.recording(liveAudio.clientId))).statusCode).toBe(302);
  const dry = await runRetention(db, { now, dryRun: true });
  expect(dry).toMatchObject({ photos: 1, recordings: 1, contacts: 1 });
  expect(dry.uploads).toBeGreaterThanOrEqual(1);
  expect(await ms.exists(pastPhoto.objectKey)).not.toBeNull();
  expect(await runRetention(db, { now })).toEqual(dry);
  expect(await ms.exists(pastPhoto.objectKey)).toBeNull();
  expect(await ms.exists(pastAudio.key)).toBeNull();
  expect(await ms.exists(unclaimed.key)).toBeNull();
  expect(await ms.exists(livePhoto.objectKey)).not.toBeNull();
  const [edit] = await db.select().from(checkinEdit).where(eq(checkinEdit.checkinId, k.id));
  expect(edit).toMatchObject({ oldValue: { contact: "已清除", milk: ["示例奶三"] }, newValue: { contact_name: "已清除" } });
  expect((await db.select().from(checkin).where(eq(checkin.id, k.id)))[0]!.answers).toMatchObject({ contact: "已清除", contact_name: "已清除" });
  expect((await db.select().from(photo).where(eq(photo.id, pastPhoto.id)))[0]!.deletedAt).not.toBeNull();
  expect(await runRetention(db, { now })).toEqual({ photos: 0, recordings: 0, contacts: 0, uploads: 0, drafts: 0, skippedObjects: 0, failedUploads: 0 });
});

it("test 留存只发请求删除 test 对象，其余对象保留且数据库仍按期清理", async () => {
  vi.stubEnv("APP_ENV", "test");
  const remove = vi.spyOn(ms, "remove");
  try {
    const now = new Date(), past = new Date(now.getTime() - 91 * day);
    const st = await shop("跨环境留存"), k = await visit(st, outgoing, past);
    const name = randomUUID(), month = ymd(past).slice(0, 7);
    const ownAudio = await audio(st, k, past);
    const foreignAudio = await audio(st, k, past, true, `audio/production/${st.code}/${month}/${name}.webm`);
    const oldAudio = await audio(st, k, past, true, `audio/SL-001/${month}/${name}.webm`);
    const ownPhoto = await attachment(k, past);
    const foreignPhoto = `photo/production/SL/${name}.png`, oldPhoto = `photo/SL/${name}.png`;
    await db.insert(photo).values([foreignPhoto, oldPhoto].map((objectKey) => ({ checkinId: k.id, takenAt: past, createdAt: past, expiresOn: ymd(past), objectKey })));
    for (const key of [foreignPhoto, oldPhoto]) await ms.put(key, PNG, "image/png");
    expect(await runRetention(db, { now, dryRun: true })).toMatchObject({ photos: 3, recordings: 3, skippedObjects: 4 });
    expect(remove).not.toHaveBeenCalled();
    expect(await runRetention(db, { now })).toMatchObject({ photos: 3, recordings: 3, skippedObjects: 4 });
    expect(remove.mock.calls.flat().sort()).toEqual([ownAudio.key, ownPhoto.objectKey].sort());
    for (const key of [foreignAudio.key, oldAudio.key, foreignPhoto, oldPhoto]) expect(await ms.exists(key)).not.toBeNull();
    const recordings = await db.select().from(recording).where(eq(recording.checkinId, k.id));
    const photos = await db.select().from(photo).where(eq(photo.checkinId, k.id));
    expect([...recordings, ...photos].map((row) => row.deletedAt)).toEqual(Array(6).fill(now));
  } finally {
    remove.mockRestore();
    vi.stubEnv("APP_ENV", "dev");
  }
});

it("同一账号并发申请最多 30 张，已消费和已过期票据释放额度", async () => {
  const issue = (s: Session) => s.call("POST", "/api/sales/uploads", {
    kind: "photo", contentType: "image/png", purpose: "store_report", reportClientId: randomUUID(),
  });
  const replies = await Promise.all(Array.from({ length: 35 }, () => issue(spare)));
  expect(replies.map((r) => r.statusCode).sort()).toEqual([...Array(30).fill(200), ...Array(5).fill(429)]);
  for (const r of replies.filter((r) => r.statusCode === 429)) expect(r.json().error).toBe("too_many_uploads");
  const ids = replies.filter((r) => r.statusCode === 200).map((r) => r.json<Upload>().uploadId);
  const otherAccount = await issue(a);
  expect(otherAccount.statusCode).toBe(200);
  ids.push(otherAccount.json<Upload>().uploadId);
  try {
    await db.update(photoUpload).set({ status: "consumed" }).where(eq(photoUpload.id, ids[0]!));
    await db.update(photoUpload).set({ expiresAt: new Date(Date.now() - day) }).where(eq(photoUpload.id, ids[1]!));
    const next = await Promise.all(Array.from({ length: 3 }, () => issue(spare)));
    expect(next.map((r) => r.statusCode).sort()).toEqual([200, 200, 429]);
    ids.push(...next.filter((r) => r.statusCode === 200).map((r) => r.json<Upload>().uploadId));
  } finally {
    await db.delete(photoUpload).where(inArray(photoUpload.id, ids));
  }
});

it("未认领照片清理跨批继续，同批删除失败的票据保留供重试", async () => {
  const now = new Date(), reportClientId = randomUUID();
  const ids = Array.from({ length: 101 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  const keys = ids.map((id) => `photo/${mediaEnvironment()}/SL/${id}.png`);
  await db.insert(photoUpload).values(ids.map((id, i) => ({
    id, objectKey: keys[i]!, environment: mediaEnvironment(), purpose: "store_report", reportClientId,
    cityId: sl.id, userId: outgoing.userId, roleId: outgoing.roleId, salespersonId: outgoing.id, expiresAt: new Date(now.getTime() - day),
  })));
  let nextBatchUnlocked = false;
  const remove = vi.spyOn(ms, "remove").mockImplementationOnce(async () => {
    await db.transaction(async (t) => {
      await t.select({ id: photoUpload.id }).from(photoUpload).where(eq(photoUpload.id, ids[100]!)).for("update", { noWait: true });
    });
    nextBatchUnlocked = true;
    throw new Error("合成删除故障");
  });
  try {
    expect(await cleanUnclaimedUploads(db, now)).toEqual({ count: 100, skipped: 0, failed: 1 });
    expect(nextBatchUnlocked).toBe(true);
    expect(remove.mock.calls.flat()).toEqual(keys);
    const left = await db.select({ id: photoUpload.id }).from(photoUpload).where(inArray(photoUpload.id, ids));
    expect(left).toEqual([{ id: ids[0] }]);
    expect(await cleanUnclaimedUploads(db, now)).toEqual({ count: 1, skipped: 0, failed: 0 });
  } finally {
    remove.mockRestore();
  }
});

it("录音限制活动会话、单段字节和暂存配额，正常分块收尾并清理废段", async () => {
  const st = await shop("合成录音门店");
  const start = (clientId = randomUUID()) => a.call("POST", "/api/sales/recordings", { clientId, store: st.code, startedAt: new Date().toISOString(), mime: "audio/webm" });
  const ids = Array.from({ length: RECORDING_ACTIVE_PER_USER }, () => randomUUID());
  for (const id of ids) expect((await start(id)).statusCode).toBe(200);
  expect((await start()).statusCode).toBe(409);
  const put = (id: string, seq: number, payload: Buffer) => app.inject({
    method: "PUT", url: `/api/sales/recordings/${id}/chunks/${seq}`, payload, headers: { "content-type": "audio/webm" }, cookies: { fo_session: a.token },
  });
  const reserved = join(root, "spool", "rec", ids[2]!);
  mkdirSync(reserved, { recursive: true });
  const existingChunk = join(reserved, "00000");
  writeFileSync(existingChunk, "");
  truncateSync(existingChunk, RECORDING_SPOOL_BYTES / 3);
  try {
    expect((await put(ids[0]!, 0, Buffer.from("合成录音"))).statusCode).toBe(507);
  } finally { rmSync(reserved, { recursive: true, force: true }); }
  expect((await put(ids[0]!, 0, Buffer.from("合成录音"))).statusCode).toBe(200);
  expect((await a.call("POST", `/api/sales/recordings/${ids[0]}/close`, { chunks: 1, durationS: 1, reason: "user" })).json()).toMatchObject({ status: "已上传" });
  const chunk = Buffer.alloc(RECORDING_CHUNK_BYTES);
  for (let i = 0; i < RECORDING_MAX_BYTES / RECORDING_CHUNK_BYTES; i++) expect((await put(ids[1]!, i, chunk)).statusCode).toBe(200);
  expect((await put(ids[1]!, RECORDING_MAX_BYTES / RECORDING_CHUNK_BYTES, Buffer.from([1]))).statusCode).toBe(413);
  await db.update(recording).set({ createdAt: new Date(Date.now() - RECORDING_IDLE_MS - day) })
    .where(eq(recording.clientId, ids[1]!));
  expect(await cleanAbandonedRecordings(db)).toBe(1);
  expect(existsSync(join(root, "spool", "rec", ids[1]!))).toBe(false);
  expect((await start()).statusCode).toBe(200);
});

it("对账单限制真实大小、解压体积和行数，正常工作簿可继续导入", async () => {
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const oversized = await ops.call("POST", ledgerRoute, ledgerPayload(Buffer.alloc(LEDGER_FILE_LIMIT + 1).toString("base64")));
    expect(oversized.statusCode).toBe(413);
    const small = Buffer.from(workbook(["示例"]), "base64");
    expect(() => checkWorkbookZip(small)).not.toThrow();
    expect(() => checkWorkbookZip(small, 4096)).toThrow("超过解压上限");
    expect((await ops.call("POST", ledgerRoute, ledgerPayload(workbook(["示例"], { hugeRow: true })))).statusCode).toBe(400);
    expect((await ops.call("POST", ledgerRoute, ledgerPayload(workbook(["示例"], { amount: 510 })))).statusCode).toBe(200);
  } finally { spy.mockRestore(); }
});

it("月度步骤成功正常返回，失败固定提示与关联 ID，响应、库和日志无原始参数", async () => {
  const marker = "SQL_PARAMETER_SYNTHETIC";
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    setAmapFetcher(async () => ({ status: "0", infocode: "10044", info: marker }), join(root, "amap-fail"));
    const tok = await ops.call("POST", "/api/ops/month-update/collect", { city: sl.code, wait: true });
    expect(tok.statusCode).toBe(200);
    expect(tok.json().steps.collect).toMatchObject({ status: "中断", stop: "门店采集中断，请稍后重试", requestId: expect.any(String) });
    expect(tok.body).not.toContain(marker);
    const [m] = await db.select().from(monthUpdate).where(eq(monthUpdate.cityId, sl.id));
    expect(JSON.stringify(m!.steps)).not.toContain(marker);
    expect(JSON.stringify(spy.mock.calls)).not.toContain(marker);
    setAmapFetcher(async () => ({ status: "1", pois: [] }), join(root, "amap-ok"));
    expect((await cross.call("POST", "/api/ops/month-update/collect", { city: other.code, wait: true })).json().steps.collect.status).toBe("已完成");
  } finally {
    setAmapFetcher(undefined);
    spy.mockRestore();
  }
});

it("牛奶品牌按城市预置和管理，本城可写，异城字典与财务权限隔离", async () => {
  const get = (c: City) => `/api/milk-brands?city=${c.code}`;
  expect((await hq.call("GET", "/api/milk-brands")).statusCode).toBe(400);
  expect((await hq.call("GET", get(other))).json()).toHaveLength(6);
  expect((await cross.call("GET", get(sl))).statusCode).toBe(403);
  expect((await a.call("GET", "/api/milk-brands")).json()).toHaveLength(6);
  const added = await ops.call("POST", "/api/ops/milk-brands", { city: sl.code, name: "仅本城奶牌" });
  expect(added.statusCode).toBe(200);
  const m = added.json();
  expect((await ops.call("GET", get(sl))).json()).toContainEqual(m);
  expect((await cross.call("GET", get(other))).json()).toHaveLength(6);
  expect((await cross.call("DELETE", `/api/ops/milk-brands/${m.id}?city=${other.code}`)).statusCode).toBe(404);
  expect((await ops.call("DELETE", `/api/ops/milk-brands/${m.id}?city=${sl.code}`)).statusCode).toBe(200);
});

it("交接当天按录音开始时间限制列表、签发和续传，保留接手人历史读取", async () => {
  const when = new Date(), startYear = new Date(`${ymd(when).slice(0, 4)}-01-01T00:00:00+08:00`);
  const st = await shop("交接记录");
  const recent = await visit(st, outgoing, new Date(when.getTime() - 60000));
  const newYear = await visit(st, outgoing, startYear);
  const prior = await visit(st, outgoing, new Date(startYear.getTime() - 1));
  const future = await visit(st, outgoing, new Date(when.getTime() + 60_000));
  const takenNew = await attachment(newYear, newYear.deviceTime, true);
  const takenOld = await attachment(prior, prior.deviceTime, true);
  const oldAudio = await audio(st, prior, when); // 录制/收件是今年，关联打卡的业务时间属于上一年
  const currentAudio = await audio(st, recent, recent.deviceTime);
  const start = { clientId: randomUUID(), store: st.code, startedAt: when.toISOString(), mime: "audio/webm" };
  expect((await a.call("POST", "/api/sales/recordings", start)).statusCode).toBe(200);
  expect((await a.call("GET", paths.detail(st))).json().visits).toHaveLength(4);
  const move = await ops.call("POST", "/api/ops/handovers", { district: east.code, to: incoming.code, mode: "立即" });
  expect(move.statusCode).toBe(200);
  const effective = new Date(move.json().effectiveAt);
  const afterAudio = await audio(st, recent, effective, false); // 录音在交接后，关联打卡在交接前
  const chunk = (clientId: string) => app.inject({ method: "PUT", url: `/api/sales/recordings/${clientId}/chunks/0`,
    headers: { "content-type": "audio/webm" }, cookies: { fo_session: a.token }, payload: Buffer.from("合成录音") });
  const close = (clientId: string) => a.call("POST", `/api/sales/recordings/${clientId}/close`, { chunks: 1, durationS: 1, reason: "user" });
  expect((await chunk(start.clientId)).statusCode).toBe(200);
  expect((await close(start.clientId)).json()).toMatchObject({ status: "已上传" });
  const [finished] = await db.select().from(recording).where(eq(recording.clientId, start.clientId));
  expect(finished!.objectKey).toBe(`audio/${mediaEnvironment()}/${st.code}/${ymd(when).slice(0, 7)}/${start.clientId}.webm`);
  expect((await chunk(afterAudio.clientId)).statusCode).toBe(403);
  expect((await close(afterAudio.clientId)).statusCode).toBe(403);
  expect((await a.call("POST", "/api/sales/recordings", { ...start, clientId: randomUUID(), startedAt: effective.toISOString() })).statusCode).toBe(403);
  const d = (await a.call("GET", paths.detail(st))).json();
  expect(d.visits.map((v: { code: string }) => v.code).sort()).toEqual([recent.code, newYear.code].sort());
  expect(d.visits.every((v: { answers: unknown }) => JSON.stringify(v.answers) === '{"need":["价格"]}')).toBe(true);
  expect(d.recordings.map((r: { clientId: string }) => r.clientId).sort()).toEqual([oldAudio.clientId, currentAudio.clientId, start.clientId].sort());
  const home = (await a.call("GET", "/api/sales/home")).json();
  expect(home.recToday.filter((r: { store: string }) => r.store === st.code).map((r: { clientId: string }) => r.clientId).sort())
    .toEqual([oldAudio.clientId, start.clientId, ...(ymd(recent.deviceTime) === ymd(when) ? [currentAudio.clientId] : [])].sort());
  const thisWeek = (await a.call("GET", `/api/sales/records?week=${ymd(mondayAt(recent.deviceTime))}`)).json();
  const recentVisit = thisWeek.checks.find((k: { code: string }) => k.code === recent.code);
  expect(recentVisit.recordings.map((r: { clientId: string }) => r.clientId)).toContain(currentAudio.clientId);
  expect(recentVisit.recordings.map((r: { clientId: string }) => r.clientId)).not.toContain(afterAudio.clientId);
  const checks = (await a.call("GET", `/api/sales/records?week=${ymd(mondayAt(startYear))}`)).json().checks;
  expect(checks.filter((k: { store: { code: string } }) => k.store.code === st.code)).toEqual([
    expect.objectContaining({ code: newYear.code, answers: { need: ["价格"] } }),
  ]);
  expect((await a.call("GET", paths.picture(takenNew.id))).statusCode).toBe(302);
  expect((await a.call("GET", paths.picture(takenOld.id))).statusCode).toBe(404);
  expect((await a.call("GET", paths.recording(oldAudio.clientId))).statusCode).toBe(302);
  expect((await a.call("GET", paths.recording(currentAudio.clientId))).statusCode).toBe(302);
  expect((await a.call("GET", paths.recording(start.clientId))).statusCode).toBe(302);
  expect((await a.call("GET", paths.recording(afterAudio.clientId))).statusCode).toBe(403);
  const priorRecords = (await a.call("GET", `/api/sales/records?week=${ymd(mondayAt(prior.deviceTime))}`)).json().checks;
  expect(priorRecords.some((k: { code: string }) => k.code === prior.code)).toBe(false);
  for (const u of [b, ops, hq]) {
    const detail = (await u.call("GET", paths.detail(st))).json();
    expect(detail.visits.map((v: { code: string }) => v.code)).toEqual(expect.arrayContaining([prior.code, future.code]));
    expect(detail.visits[0].answers.contact).toBe("synthetic-wechat");
    expect((await u.call("GET", paths.recording(oldAudio.clientId))).statusCode).toBe(302);
  }
  expect((await b.call("GET", paths.recording(start.clientId))).statusCode).toBe(302);
  expect((await b.call("GET", "/api/sales/home")).json().recToday).not.toContainEqual(expect.objectContaining({ clientId: start.clientId }));
  expect((await spare.call("GET", paths.detail(st))).json().visits).toEqual([]);
  expect((await cross.call("GET", paths.detail(st))).statusCode).toBe(403);
});

it("交接清单截断接手后的拜访，原销售当天编辑只改记录，现负责人可以报关店", async () => {
  const before = await shop("交接时有意向", sl, west.id);
  const after = await shop("接手后新拜访", sl, west.id);
  const current = await shop("当前负责人可关店", sl, west.id);
  const original = await visit(before, incoming, new Date(Date.now() - 60_000), { result: "meet_yes" });
  const move = await ops.call("POST", "/api/ops/handovers", { district: west.code, to: outgoing.code, mode: "立即" });
  expect(move.statusCode).toBe(200);
  const followTime = new Date(new Date(move.json().effectiveAt).getTime() + 100);
  await visit(after, outgoing, followTime, { result: "meet_yes" });
  const nowOwner = await visit(current, outgoing, followTime, { result: "absent" });
  const list = (await b.call("GET", `/api/handovers/${move.json().code}`)).json();
  expect(list.hot.map((r: { store: { code: string } }) => r.store.code)).toContain(before.code);
  expect(list.hot.map((r: { store: { code: string } }) => r.store.code)).not.toContain(after.code);
  expect((await b.call("POST", `/api/sales/checkins/${original.code}/edit`, { result: "closed" })).statusCode).toBe(200);
  expect((await db.select().from(checkin).where(eq(checkin.id, original.id)))[0]!.result).toBe("closed");
  expect((await db.select().from(store).where(eq(store.id, before.id)))[0]!.status).toBe("在营");
  expect((await a.call("POST", `/api/sales/checkins/${nowOwner.code}/edit`, { result: "closed" })).statusCode).toBe(200);
  expect((await db.select().from(store).where(eq(store.id, current.id)))[0]!.status).toBe("下线");
});

it("合并过的客户：再导入对账单，旧写法的账本行照样挂到合并后的客户", async () => {
  expect((await ops.call("POST", ledgerRoute, ledgerPayload(workbook(["示例"], { amount: 300 })))).json()).toMatchObject({ ok: true });
  const [src] = await db.select().from(customer).where(eq(customer.canonicalName, "合成账本客户"));
  const [dst] = await db.insert(customer).values({ code: "SL-C-MERGE", cityId: sl.id, shipCity: "示例市", canonicalName: "合并目标客户", kind: "终端" }).returning();
  expect(src!.kind).toBe("终端");
  await db.update(customerStore).set({ validTo: new Date() }).where(eq(customerStore.customerId, src!.id)); // 挂过的跨城门店，先作废，回到未归类
  const mr = await ops.call("POST", "/api/ops/customers/merge", { city: sl.code, from: [src!.code], into: dst!.code });
  expect(mr.statusCode, mr.body).toBe(200);
  expect((await ops.call("POST", ledgerRoute, ledgerPayload(workbook(["示例"], { amount: 640 })))).json()).toMatchObject({ ok: true });
  const ls = await db.select({ c: ledgerLine.customerId, n: ledgerLine.amount }).from(ledgerLine).where(eq(ledgerLine.rawCustomerName, "合成账本客户"));
  expect(ls).toEqual([{ c: dst!.id, n: 640 }]);
  // 汇总按合并后的客户算
  expect(await db.select({ c: customerMonth.customerId }).from(customerMonth).where(eq(customerMonth.customerId, src!.id))).toEqual([]);
  expect((await db.select().from(customerMonth).where(eq(customerMonth.customerId, dst!.id))).length).toBe(1);
});
