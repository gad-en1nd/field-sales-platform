import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { Db } from "../src/db/client.ts";
import { auditLog, checkin, checkinEdit, cooldown, district, photo, plan, planItem, recording, salesperson, store, storeReport } from "../src/db/schema/index.ts";
import { getSetting } from "../src/domain/settings.ts";
import { isoWeekday, mondayAt, ymd } from "../src/domain/week.ts";
import { BACKFILL_DAYS, CLOCK_SKEW_MAX_MS, cooldownOf, DAY_MS, inBoundary, reviewFlags } from "../src/domain/checkin.ts";
import { localStore, setMediaStore } from "../src/media/store.ts";
import { freshDb, login, PHONE } from "./helpers.ts";

// 销售端：打卡判定、幂等、同店同日合并、冷却、当天修改、我的记录、录音收块转码、上报新店、看照片的权限
let db: Db, pool: { end(): Promise<void> }, password: string, app: ReturnType<typeof buildApp>;
let mine: (typeof store.$inferSelect)[], other: typeof store.$inferSelect;
const RULES = { radius: 300, accMax: 150, tripKm: 2, tripKmh: 80, photoMin: 15, lateHours: 36, cooldownDays: 5 };

beforeAll(async () => {
  ({ db, pool, password } = await freshDb());
  setMediaStore(localStore(mkdtempSync(join(tmpdir(), "fo-media-")), "test-secret"));
  process.env.SPOOL_DIR = mkdtempSync(join(tmpdir(), "fo-spool-"));
  const local = join(homedir(), ".local/bin");
  if (existsSync(join(local, "ffmpeg"))) { process.env.FFMPEG_PATH ??= join(local, "ffmpeg"); process.env.FFPROBE_PATH ??= join(local, "ffprobe"); }
  app = buildApp(db);
  mine = (await db.select({ s: store }).from(store).innerJoin(district, eq(district.id, store.districtId))
    .where(and(eq(district.name, "示例东区"), eq(store.status, "在营"))).limit(12)).map((x) => x.s);
  [other] = (await db.select({ s: store }).from(store).innerJoin(district, eq(district.id, store.districtId))
    .where(and(eq(district.name, "示例北区"), eq(store.status, "在营"))).limit(1)).map((x) => x.s) as [typeof store.$inferSelect];
});
afterAll(async () => { setMediaStore(null); await app.close(); await pool.end(); });

const as = (name: string) => login(app, PHONE[name]!, password);
type Call = Awaited<ReturnType<typeof as>>["call"];
/** 门店往北偏 m 米的一点 */
const near = (s: { lng: number; lat: number }, m: number) => ({ lng: s.lng, lat: s.lat + m / 111_000, rawLng: s.lng - 0.005, rawLat: s.lat, rawCrs: "wgs84" as const, accuracy: 15 });

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB0gAAAAASUVORK5CYII=", "base64");

/** 拿上传许可，把一张合成照片传到本机存储。 */
async function upload(call: Call, cookie: string, target: { purpose: "checkin"; store: string } | { purpose: "store_report"; reportClientId: string }) {
  const response = await call("POST", "/api/sales/uploads", { kind: "photo", contentType: "image/png", ...target });
  if (response.statusCode !== 200) return { response, id: null };
  const t = response.json();
  const r = await app.inject({ method: "PUT", url: t.url, headers: t.headers, payload: PNG, cookies: { fo_session: cookie } });
  expect(r.statusCode).toBe(200);
  return { response, id: t.uploadId as string };
}

async function checkinAt(u: Awaited<ReturnType<typeof as>>, s: typeof store.$inferSelect, o: { m?: number | null; result?: string; at?: Date; answers?: object; photoAt?: Date | null; clientId?: string; uploadPhoto?: boolean; clockSkewMs?: number }) {
  const at = o.at ?? new Date();
  const ticket = o.uploadPhoto === false ? null : await upload(u.call, u.token, { purpose: "checkin", store: s.code });
  if (ticket) expect(ticket.response.statusCode).toBe(s.id === other.id ? 403 : 200);
  const pid = ticket?.id ?? randomUUID();
  return u.call("POST", "/api/sales/checkins", {
    clientId: o.clientId ?? randomUUID(), store: s.code, deviceTime: at.toISOString(),
    fix: o.m === null ? null : near(s, o.m ?? 30), photos: [{ id: pid, takenAt: o.photoAt === null ? null : (o.photoAt ?? at).toISOString(), source: "live" }],
    result: o.result ?? "absent", answers: o.answers ?? {}, note: "测试", clockSkewMs: o.clockSkewMs,
  });
}

describe("判定规则（纯函数）", () => {
  const store0 = { lng: 116.7, lat: 39.6 }, t = new Date("2025-11-10T10:00:00+08:00");
  it("正常、距离异常、定位不准、无定位、行程异常、照片时间不符、补传过晚", () => {
    const base = { store: store0, deviceTime: t, serverTime: t, prev: null, photos: [{ takenAt: t }], rules: RULES };
    expect(reviewFlags({ ...base, fix: { lng: 116.7, lat: 39.6003, accuracy: 20 } }).flags).toEqual([]);
    expect(reviewFlags({ ...base, fix: { lng: 116.7, lat: 39.606, accuracy: 20 } }).flags).toEqual(["距离异常"]);
    expect(reviewFlags({ ...base, fix: { lng: 116.7, lat: 39.6, accuracy: 180 } }).flags).toEqual(["定位不准"]);
    expect(reviewFlags({ ...base, fix: null }).flags).toEqual(["无定位"]);
    expect(reviewFlags({ ...base, fix: { lng: 116.7, lat: 39.6, accuracy: 10 }, prev: { at: new Date(t.getTime() - 180_000), pt: { lng: 116.75, lat: 39.6 } } }).flags).toEqual(["行程异常"]);
    expect(reviewFlags({ ...base, fix: { lng: 116.7, lat: 39.6, accuracy: 10 }, photos: [{ takenAt: new Date(t.getTime() - 3600_000) }] }).flags).toEqual(["照片时间不符"]);
    expect(reviewFlags({ ...base, fix: { lng: 116.7, lat: 39.6, accuracy: 10 }, photos: [{ takenAt: null }] }).flags).toEqual(["照片时间不符"]);
    expect(reviewFlags({ ...base, fix: { lng: 116.7, lat: 39.6, accuracy: 10 }, serverTime: new Date(t.getTime() + 37 * 3600_000) }).flags).toEqual(["补传过晚"]);
  });
  it("冷却：暂无意向 21、拒绝 60、没见到 5，连续第 2 次没见到 21；有意向、约了下次不冷却", () => {
    expect(cooldownOf("meet_no", 0, RULES)).toEqual({ days: 21, reason: "拜访结果" });
    expect(cooldownOf("refused", 0, RULES)).toEqual({ days: 60, reason: "拒绝" });
    expect(cooldownOf("absent", 0, RULES)).toEqual({ days: 5, reason: "拜访结果" });
    expect(cooldownOf("absent", 1, RULES)).toEqual({ days: 21, reason: "连续没见到" });
    expect(cooldownOf("meet_yes", 0, RULES)).toBeNull();
    expect(cooldownOf("follow", 0, RULES)).toBeNull();
  });
  it("区界判点", () => {
    const sq: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
    expect(inBoundary([0.5, 0.5], [sq])).toBe(true);
    expect(inBoundary([1.5, 0.5], [sq])).toBe(false);
  });
});

describe("销售端接口", () => {
  it("首页：本周已发布的计划、名额、阈值；运营用不了销售端", async () => {
    const s = await as("测试·销售甲");
    const r = await s.call("GET", "/api/sales/home");
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.me.name).toBe("销售甲");
    expect(b.areas.map((x: { name: string }) => x.name).sort()).toEqual(["示例东区", "示例南区", "示例新区"].sort());
    expect(b.quota).toHaveLength(7);
    expect(b.rules).toMatchObject({ radius: 300, accMax: 150, lateHours: 36, cooldownDays: 5 });
    expect(b.plan).not.toBeNull();
    const ops = await as("测试·城市运营");
    expect((await ops.call("GET", "/api/sales/home")).statusCode).toBe(403);
  });

  it("正常打卡：无需复核、计划卡变已打卡、冷却 5 天；同一个 clientId 重交返回同一条", async () => {
    const s = await as("测试·销售甲");
    // 今天可能是周末（名额 0、引擎排不出卡）：手动在本周计划里加一张今天的卡
    await s.call("GET", "/api/sales/home");
    const [pl] = await db.select().from(plan).innerJoin(salesperson, eq(salesperson.id, plan.salespersonId)).where(and(eq(salesperson.name, "销售甲"), eq(plan.weekMonday, ymd(mondayAt()))));
    const [card] = await db.insert(planItem).values({ planId: pl!.plan.id, storeId: mine[0]!.id, lane: "5", reason: "测试", weekday: isoWeekday(), seq: 99 }).returning();
    const home = (await s.call("GET", "/api/sales/home")).json();
    expect(home.plan.items.some((x: { id: number }) => x.id === card!.id)).toBe(true);
    const st = mine[0];
    const clientId = randomUUID();
    const r = await checkinAt(s, st!, { clientId });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b).toMatchObject({ review: "无需", flags: [], inPlan: true });
    expect(b.cooldown.reason).toBe("拜访结果");
    expect((await db.select().from(planItem).where(eq(planItem.id, card!.id)))[0]!.status).toBe("已打卡");
    const again = await checkinAt(s, st!, { clientId });
    expect(again.json()).toMatchObject({ code: b.code, duplicate: true });
    expect((await db.select().from(checkin).where(eq(checkin.clientId, clientId))).length).toBe(1);
    const [p] = await db.select().from(photo).innerJoin(checkin, eq(checkin.id, photo.checkinId)).where(eq(checkin.code, b.code));
    expect(p!.photo.source).toBe("live");
  });

  it("照片没传完先不收；不是自己片区的店不能打卡；见到负责人要填称呼、联系方式、现用牛奶", async () => {
    const s = await as("测试·销售甲");
    expect((await checkinAt(s, mine[1]!, { uploadPhoto: false })).statusCode).toBe(409);
    expect((await checkinAt(s, other, {})).statusCode).toBe(403);
    const r = await checkinAt(s, mine[1]!, { result: "meet_yes", answers: { contact_name: "王老板" } });
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toContain("微信或联系方式");
    const ok = await checkinAt(s, mine[1]!, { result: "meet_yes", answers: { contact_name: "王老板", contact: "wx123", milk: ["示例奶二"], vol: "6–10 箱", junk: "x" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().cooldown).toBeNull();
    const [k] = await db.select().from(checkin).where(eq(checkin.code, ok.json().code));
    expect(k!.answers).toEqual({ contact_name: "王老板", contact: "wx123", milk: ["示例奶二"], vol: "6–10 箱" });
  });

  it("距离异常、无定位、照片读不到时间、补传过晚都进待复核", async () => {
    const s = await as("测试·销售甲");
    const far = await checkinAt(s, mine[2]!, { m: 600 });
    expect(far.json()).toMatchObject({ review: "待复核", flags: ["距离异常"] });
    const noloc = await checkinAt(s, mine[3]!, { m: null, at: new Date(Date.now() + 1000) });
    expect(noloc.json().flags).toContain("无定位");
    const old = await checkinAt(s, mine[4]!, { at: new Date(Date.now() - 38 * 3600_000), photoAt: null });
    expect(old.json().flags).toEqual(expect.arrayContaining(["补传过晚", "照片时间不符"]));
  });

  it("超前 20 天标复核、时差截到上限，正常离线补传无需复核，太久以前的拒收", async () => {
    const s = await as("测试·销售甲"), st = mine[9]!;
    const now = Date.now();
    const future = await checkinAt(s, st, { at: new Date(now + 20 * DAY_MS), clockSkewMs: 2147483647 });
    expect(future.statusCode).toBe(200);
    expect(future.json()).toMatchObject({ review: "待复核", flags: ["拍摄时间异常", "设备时间超前"] });
    const offline = await checkinAt(s, st, { at: new Date(now - 3 * 3600_000), clockSkewMs: -2147483648 });
    expect(offline.statusCode).toBe(200);
    expect(offline.json()).toMatchObject({ review: "无需", flags: [] });
    const clocks = await db.select({ code: checkin.code, skew: checkin.clockSkewMs }).from(checkin)
      .where(inArray(checkin.code, [future.json().code, offline.json().code]));
    expect(Object.fromEntries(clocks.map((c) => [c.code, c.skew])))
      .toEqual({ [future.json().code]: CLOCK_SKEW_MAX_MS, [offline.json().code]: -CLOCK_SKEW_MAX_MS });
    const stale = await checkinAt(s, st, { at: new Date(now - (BACKFILL_DAYS + 1) * DAY_MS), uploadPhoto: false });
    expect(stale.statusCode).toBe(400);
    expect(stale.json().message).toContain(`超过 ${BACKFILL_DAYS} 天`);
  });

  it("旧门头照从入库日起保留，驳回其关店打卡时恢复门店并审计，仍可撤销驳回", async () => {
    const s = await as("测试·销售甲"), ops = await as("测试·城市运营"), st = mine[10]!;
    const r = await checkinAt(s, st, { result: "closed", photoAt: new Date(Date.now() - 200 * DAY_MS) });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ review: "待复核", flags: expect.arrayContaining(["拍摄时间异常"]) });
    const [k] = await db.select().from(checkin).where(eq(checkin.code, r.json().code));
    const [p] = await db.select().from(photo).where(eq(photo.checkinId, k!.id));
    const days = (await getSetting(db, "media_retention_days")).value;
    expect(p!.expiresOn).toBe(ymd(new Date(p!.createdAt.getTime() + days * DAY_MS)));
    expect((await db.select().from(store).where(eq(store.id, st.id)))[0]!.status).toBe("下线");

    const reject = await ops.call("POST", `/api/ops/checkins/${k!.code}/review`, { action: "reject", reason: "门头照对不上" });
    expect(reject.statusCode).toBe(200);
    expect(reject.json().reopened).toBe(true);
    expect((await db.select().from(store).where(eq(store.id, st.id)))[0])
      .toMatchObject({ status: "在营", offlineReason: null, offlineAt: null });
    const logs = await db.select().from(auditLog).where(and(eq(auditLog.tableName, "store"), eq(auditLog.rowId, String(st.id))));
    expect(logs).toEqual(expect.arrayContaining([expect.objectContaining({ before: expect.objectContaining({ status: "下线" }),
      after: { status: "在营", sourceCheckinId: k!.id } })]));
    expect((await ops.call("POST", `/api/ops/checkins/${k!.code}/unreject`, {})).statusCode).toBe(200);
    expect((await db.select().from(checkin).where(eq(checkin.id, k!.id)))[0]!.reviewStatus).toBe("待复核");
  });

  it("还有后续有效报关店打卡时保持门店下线", async () => {
    const s = await as("测试·销售甲"), ops = await as("测试·城市运营"), st = mine[11]!;
    const first = await checkinAt(s, st, { result: "closed", m: null });
    expect(first.statusCode).toBe(200);
    const next = await checkinAt(s, st, { result: "closed", m: null });
    expect(next.statusCode).toBe(200);
    const reject = await ops.call("POST", `/api/ops/checkins/${first.json().code}/review`, { action: "reject", reason: "其他" });
    expect(reject.statusCode).toBe(200);
    expect(reject.json().reopened).toBe(false);
    expect((await db.select().from(store).where(eq(store.id, st.id)))[0])
      .toMatchObject({ status: "下线", offlineReason: "销售报关店" });
    const rejectNext = await ops.call("POST", `/api/ops/checkins/${next.json().code}/review`, { action: "reject", reason: "其他" });
    expect(rejectNext.statusCode).toBe(200);
    expect(rejectNext.json().reopened).toBe(true);
    expect((await db.select().from(store).where(eq(store.id, st.id)))[0]!.status).toBe("在营");
  });

  it("同店同日合并：以最后一次为准，冷却只留最后那条；连续没见到改用长冷却", async () => {
    const s = await as("测试·销售甲");
    const st = mine[5]!, now = Date.now();
    const a = (await checkinAt(s, st, { result: "absent", at: new Date(now - 72 * 3600_000) })).json();
    const b = (await checkinAt(s, st, { result: "absent", at: new Date(now - 48 * 3600_000) })).json();
    const c1 = (await checkinAt(s, st, { result: "absent", at: new Date(now - 60_000) })).json();
    const c2 = (await checkinAt(s, st, { result: "refused", at: new Date(now) })).json();
    expect(a.cooldown.reason).toBe("拜访结果");
    expect(b.cooldown.reason).toBe("连续没见到");
    expect(c1.cooldown.reason).toBe("连续没见到");
    expect(c2.cooldown).toMatchObject({ reason: "拒绝" });
    const [k1] = await db.select().from(checkin).where(eq(checkin.code, c1.code));
    const [k2] = await db.select().from(checkin).where(eq(checkin.code, c2.code));
    expect(k1!.mergedIntoId).toBe(k2!.id);
    const live = await db.select().from(cooldown).where(and(eq(cooldown.storeId, st.id), isNull(cooldown.revokedAt)));
    expect(live.map((x) => x.sourceCheckinId).sort()).toEqual([k2!.id, ...(await db.select({ id: checkin.id }).from(checkin).where(inArray(checkin.code, [a.code, b.code]))).map((x) => x.id)].sort());
  });

  it("当天改结果：记修改、冷却跟着换；门店已关直接下线", async () => {
    const s = await as("测试·销售甲");
    const st = mine[6]!;
    const r = (await checkinAt(s, st, { result: "absent", m: null })).json();
    const e = await s.call("POST", `/api/sales/checkins/${r.code}/edit`, { result: "meet_no", note: "改了", answers: { contact_name: "张姐", contact: "139", milk: ["示例奶四"] } });
    expect(e.json().changed).toEqual(expect.arrayContaining(["result", "note", "answers"]));
    const [k] = await db.select().from(checkin).where(eq(checkin.code, r.code));
    expect(k!.result).toBe("meet_no");
    expect((await db.select().from(checkinEdit).where(eq(checkinEdit.checkinId, k!.id))).length).toBe(3);
    const cds = await db.select().from(cooldown).where(and(eq(cooldown.sourceCheckinId, k!.id), isNull(cooldown.revokedAt)));
    expect(cds.map((x) => x.until)).toHaveLength(1);
    await s.call("POST", `/api/sales/checkins/${r.code}/edit`, { result: "closed", answers: {} });
    expect((await db.select().from(store).where(eq(store.id, st.id)))[0]).toMatchObject({ status: "下线", offlineReason: "销售报关店" });
    const direct = await as("测试·直管");
    expect((await direct.call("POST", `/api/sales/checkins/${r.code}/edit`, { result: "absent", answers: {} })).statusCode).toBe(404);
    const ops = await as("测试·城市运营");
    const reject = await ops.call("POST", `/api/ops/checkins/${r.code}/review`, { action: "reject", reason: "其他" });
    expect(reject.statusCode).toBe(200);
    expect(reject.json().reopened).toBe(true);
  });

  it("我的记录：周报、日记录、本周打卡（带照片）；当日备注", async () => {
    const s = await as("测试·销售甲");
    expect((await s.call("POST", "/api/sales/day-note", { note: "下午下雨" })).statusCode).toBe(200);
    const b = (await s.call("GET", "/api/sales/records")).json();
    expect(b.week.current).toBe(true);
    expect(b.report.visits).toBeGreaterThan(0);
    const today = b.days.find((d: { today: boolean }) => d.today);
    expect(today.note).toBe("下午下雨");
    expect(b.checks.length).toBeGreaterThan(3);
    expect(b.checks[0].photos[0].id).toBeTypeOf("number");
    const pid = b.checks[0].photos[0].id;
    const own = await s.call("GET", `/api/media/photo/${pid}`);
    expect(own.statusCode).toBe(302);
    const img = await s.call("GET", own.headers.location as string);
    expect(img.statusCode).toBe(200);
    expect(img.rawPayload).toEqual(PNG);
    const direct = await as("测试·直管");
    expect((await direct.call("GET", `/api/media/photo/${pid}`)).statusCode).toBe(404);
    const ops = await as("测试·城市运营");
    expect((await ops.call("GET", `/api/media/photo/${pid}`)).statusCode).toBe(302);
  });

  it("录音：开一段、分块交、缺块不收尾、收齐后拼接转码，先录后打卡也挂上", async () => {
    const s = await as("测试·销售甲");
    const st = mine[7]!, clientId = randomUUID();
    let raw: Buffer;
    try {
      const out = join(mkdtempSync(join(tmpdir(), "fo-a-")), "a.webm");
      execFileSync(process.env.FFMPEG_PATH ?? "ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:a", "libopus", "-b:a", "32k", out]);
      raw = readFileSync(out);
    } catch { raw = Buffer.from("not-really-audio-".repeat(500)); }
    expect((await s.call("POST", "/api/sales/recordings", { clientId, store: st.code, startedAt: new Date().toISOString(), mime: "audio/webm;codecs=opus" })).statusCode).toBe(200);
    const n = 3, size = Math.ceil(raw.length / n);
    const put = (i: number) => app.inject({ method: "PUT", url: `/api/sales/recordings/${clientId}/chunks/${i}`, headers: { "content-type": "audio/webm" },
      payload: raw.subarray(i * size, (i + 1) * size), cookies: { fo_session: s.token } });
    expect((await put(0)).statusCode).toBe(200);
    expect((await put(2)).statusCode).toBe(200);
    expect((await s.call("POST", `/api/sales/recordings/${clientId}/close`, { chunks: n, durationS: 3, reason: "hidden" })).statusCode).toBe(409);
    expect((await put(1)).statusCode).toBe(200);
    const c = await s.call("POST", `/api/sales/recordings/${clientId}/close`, { chunks: n, durationS: 3, reason: "hidden" });
    expect(c.json()).toMatchObject({ ok: true, status: "已上传" });
    const [r] = await db.select().from(recording).where(eq(recording.clientId, clientId));
    expect(r).toMatchObject({ status: "已上传", interrupted: true, segCount: 3 });
    if (c.json().transcoded) { expect(r!.objectKey).toMatch(/\.m4a$/); expect(Math.abs(r!.durationS! - 3)).toBeLessThanOrEqual(1); }
    const k = (await checkinAt(s, st, { result: "absent" })).json();
    const [k2] = await db.select().from(checkin).where(eq(checkin.code, k.code));
    expect((await db.select().from(recording).where(eq(recording.clientId, clientId)))[0]!.checkinId).toBe(k2!.id);
    expect((await s.call("GET", `/api/media/recording/${clientId}`)).statusCode).toBe(302);
  });

  it("上报新店：落在本人片区建为待审核，马上能打卡（计划外）；别的销售看不到，运营能审", async () => {
    const s = await as("测试·销售甲");
    const base = mine[8]!, at = near(base, 400);
    const nb = (await s.call("GET", `/api/sales/nearby?lng=${base.lng}&lat=${base.lat}&name=${encodeURIComponent(base.name)}`)).json();
    expect(nb.district).toMatchObject({ name: "示例东区", mine: true });
    expect(nb.similar[0].code).toBe(base.code);
    const clientId = randomUUID();
    const { id: pid, response } = await upload(s.call, s.token, { purpose: "store_report", reportClientId: clientId });
    expect(response.statusCode).toBe(200);
    const r = await s.call("POST", "/api/sales/store-reports", { clientId, name: "测试新开的小店", bizType: "coffee", fix: at,
      photo: { id: pid, takenAt: new Date(Date.now() + 60 * 60_000).toISOString(), source: "live" }, deviceTime: new Date().toISOString() });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ district: "示例东区", mine: true });
    const [ns] = await db.select().from(store).where(eq(store.code, r.json().store));
    expect(ns).toMatchObject({ status: "待审核", source: "sales_report" });
    // 销售看得到自己上报的处理结果
    expect((await s.call("GET", "/api/sales/store-reports")).json().rows[0]).toMatchObject({ code: r.json().report, name: "测试新开的小店", result: "待审核", reason: null });
    const review = await as("测试·城市运营");
    const pending = (await review.call("GET", "/api/ops/month-update?city=SL")).json();
    expect(pending.reports).toEqual(expect.arrayContaining([expect.objectContaining({ code: r.json().report, note: expect.stringContaining("拍摄时间异常") })]));
    expect((await review.call("POST", `/api/ops/store-reports/${r.json().report}/reject`, { note: "同址已有门店" })).statusCode).toBe(200);
    expect((await s.call("GET", "/api/sales/store-reports")).json().rows[0]).toMatchObject({ result: "驳回", reason: "同址已有门店" });
    await db.update(storeReport).set({ result: null, reviewedAt: null, reviewerId: null }).where(eq(storeReport.code, r.json().report));
    await db.update(store).set({ status: "待审核" }).where(eq(store.code, r.json().store));
    expect((await checkinAt(s, ns!, { result: "meet_no", answers: { contact_name: "老板", contact: "138", milk: ["示例奶三"] } })).json().inPlan).toBe(false);
    const direct = await as("测试·直管");
    expect((await direct.call("GET", `/api/stores/${ns!.code}`)).statusCode).toBe(404);
    expect((await direct.call("GET", "/api/stores?city=SL")).json().some((x: { code: string }) => x.code === ns!.code)).toBe(false);
    expect((await s.call("GET", "/api/stores?city=SL")).json().some((x: { code: string }) => x.code === ns!.code)).toBe(true);
    const ops = await as("测试·城市运营");
    const mu = (await ops.call("GET", "/api/ops/month-update?city=SL")).json();
    expect(mu.reports.some((x: { store: { code: string } }) => x.store.code === ns!.code)).toBe(true);
    const [rep] = await db.select().from(storeReport).where(eq(storeReport.storeId, ns!.id));
    const [ph] = await db.select().from(photo).where(eq(photo.storeReportId, rep!.id));
    expect((await direct.call("GET", `/api/media/photo/${ph!.id}`)).statusCode).toBe(404);
    expect((await ops.call("GET", `/api/media/photo/${ph!.id}`)).statusCode).toBe(302);
  });
});


