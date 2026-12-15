import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/client.ts";
import {
  appUser, auditLog, brandGroup, checkin, district, districtOwner, photo, salesperson, store, storeBrand, userRole,
} from "../src/db/schema/index.ts";
import { freshDb } from "./helpers.ts";

// 数据库层的规则与导入结果。
let db: Db, pool: { end(): Promise<void> }, stores: Awaited<ReturnType<typeof freshDb>>["stores"];

beforeAll(async () => ({ db, pool, stores } = await freshDb()));
afterAll(async () => pool.end());

const rejects = async (p: Promise<unknown>, msg: RegExp) => {
  const e = await p.then(() => null, (x: unknown) => x as Error & { cause?: Error });
  expect(e, "应当被拒绝").not.toBeNull();
  expect(`${e!.message} ${e!.cause?.message ?? ""}`).toMatch(msg);
};

async function someCheckin(answers: Record<string, unknown> = {}) {
  const [s] = await db.select().from(store).where(sql`district_id is not null`).limit(1);
  const [sp] = await db.select().from(salesperson).limit(1);
  const [u] = await db.select().from(appUser).limit(1);
  const [c] = await db.insert(checkin).values({
    code: `SL-K-T${Math.random().toString(36).slice(2, 8)}`, clientId: randomUUID(), storeId: s!.id, salespersonId: sp!.id, userId: u!.id,
    deviceTime: new Date(), lng: s!.lng, lat: s!.lat, answers,
  }).returning();
  return c!;
}

describe("示例数据导入结果", () => {
  it("示例门店 1,400 家，业态齐全，没有落单的区县", () => {
    expect(stores.built).toBe(1400);
    expect(Object.keys(stores.biz).sort()).toEqual(["bakery", "coffee", "tea"]);
    expect(stores.chain).toBeGreaterThan(0);
    expect(stores.brandGroups).toBeGreaterThan(0);
    expect(stores.noDistrict).toBe(0);
  });
  it("区县齐全、每家店都归到区县", async () => {
    const rows = await db.execute<{ name: string; n: string }>(sql`select d.name, count(*) n from store s join district d on d.id = s.district_id group by 1`);
    const got = Object.fromEntries(rows.rows.map((r) => [r.name, Number(r.n)]));
    expect(got).toEqual(Object.fromEntries(["示例东区", "示例南区", "示例西区", "示例北区", "示例新区", "示例东县", "示例西县"].map((n) => [n, 200])));
  });
  it("编号带前缀，首次出现月按采集日期", async () => {
    const [s] = await db.select().from(store).limit(1);
    expect(s!.code).toMatch(/^SL-S-\d{6}$/);
    expect(s!.firstSeenMonth).toMatch(/^\d{4}-\d{2}$/);
    expect(Object.values(stores.months).reduce((a, n) => a + n, 0)).toBe(1400);
  });
});

describe("片区归属", () => {
  it("同一区县的时间段不能重叠（整区分配）", async () => {
    const [own] = await db.select().from(districtOwner).limit(1);
    const [other] = await db.select().from(salesperson).where(sql`id <> ${own!.salespersonId}`).limit(1);
    await rejects(db.insert(districtOwner).values({ districtId: own!.districtId, salespersonId: other!.id, validFrom: new Date() }), /district_owner_no_overlap/);
  });
  it("前一段关掉以后，下一段可以接上", async () => {
    const [d] = await db.select().from(district).where(eq(district.name, "示例西县"));
    const [own] = await db.select().from(districtOwner).where(eq(districtOwner.districtId, d!.id));
    const [other] = await db.select().from(salesperson).where(sql`id <> ${own!.salespersonId}`).limit(1);
    const t = new Date("2025-11-09T00:00:00+08:00");
    await db.transaction(async (tx) => {
      await tx.update(districtOwner).set({ validTo: t }).where(eq(districtOwner.id, own!.id));
      await tx.insert(districtOwner).values({ districtId: d!.id, salespersonId: other!.id, validFrom: t });
      tx.rollback();
    }).catch((e: Error) => expect(e.message).toMatch(/Rollback/));
  });
});

describe("打卡只追加", () => {
  it("不能删", async () => {
    const c = await someCheckin();
    await rejects(db.delete(checkin).where(eq(checkin.id, c.id)), /只追加/);
  });
  it("时间、位置不能改", async () => {
    const c = await someCheckin();
    await rejects(db.update(checkin).set({ deviceTime: new Date(0) }).where(eq(checkin.id, c.id)), /不能改/);
    await rejects(db.update(checkin).set({ lng: 0 }).where(eq(checkin.id, c.id)), /不能改/);
  });
  it("复核状态、当天改结果照常能改", async () => {
    const c = await someCheckin();
    await db.update(checkin).set({ reviewStatus: "通过", result: "有意向" }).where(eq(checkin.id, c.id));
  });
});

describe("联系方式打码（只追加的唯一例外）", () => {
  it("只能经 purge_checkin_contact() 打码，并记操作日志", async () => {
    const c = await someCheckin({ contact_name: "张老板", contact: "wx123", channel: "批发市场" });
    await rejects(db.update(checkin).set({ contactPurgedAt: new Date() }).where(eq(checkin.id, c.id)), /清除任务/);
    const r = await db.execute<{ ok: boolean }>(sql`select purge_checkin_contact(${c.id}, '门店下线到期') ok`);
    expect(r.rows[0]!.ok).toBe(true);
    const [after] = await db.select().from(checkin).where(eq(checkin.id, c.id));
    expect(after!.answers).toEqual({ contact_name: "已清除", contact: "已清除", channel: "批发市场" });
    expect(after!.contactPurgedAt).not.toBeNull();
    const logs = await db.select().from(auditLog).where(and(eq(auditLog.tableName, "checkin"), eq(auditLog.rowId, String(c.id))));
    expect(logs.map((l) => l.action)).toContain("purge");
  });
  it("打过就不能改回去", async () => {
    const c = await someCheckin({ contact: "10000000001" });
    await db.execute(sql`select purge_checkin_contact(${c.id}, 'test')`);
    await rejects(db.update(checkin).set({ answers: { contact: "10000000001" } }).where(eq(checkin.id, c.id)), /已清除/);
  });
  it("操作日志不能改、不能删", async () => {
    const [l] = await db.select().from(auditLog).limit(1);
    await rejects(db.update(auditLog).set({ note: "x" }).where(eq(auditLog.id, l!.id)), /只追加/);
    await rejects(db.delete(auditLog).where(eq(auditLog.id, l!.id)), /只追加/);
  });
});

describe("照片从拍摄和入库较晚的日期起算", () => {
  it("拍摄日晚于入库日时按上海时区的拍摄日 + 保留天数；行不能删", async () => {
    const c = await someCheckin();
    // 上海 11-05 00:30 = UTC 11-04 16:30，按上海日期算
    const [p] = await db.insert(photo).values({ checkinId: c.id, objectKey: `photo/t-${c.id}.jpg`,
      takenAt: new Date("2025-11-04T16:30:00Z"), createdAt: new Date("2025-11-04T15:30:00Z"), expiresOn: "2000-01-01" }).returning();
    expect(p!.expiresOn).toBe("2026-02-03");
    await rejects(db.delete(photo).where(eq(photo.id, p!.id)), /只追加/);
  });
});

describe("品牌组人工调整优先", () => {
  it("人工归组后，自动归组插不进来", async () => {
    const [m] = await db.select().from(storeBrand).limit(1);
    const [g2] = await db.insert(brandGroup).values({ cityId: 1, name: "运营新建组", nameSource: "manual" }).returning();
    await db.update(storeBrand).set({ validTo: new Date() }).where(eq(storeBrand.id, m!.id));
    await db.insert(storeBrand).values({ storeId: m!.storeId, brandGroupId: g2!.id, source: "manual" });
    // 月度重采想把它按自动规则放回原组：被拦下
    await rejects(db.insert(storeBrand).values({ storeId: m!.storeId, brandGroupId: m!.brandGroupId, source: "auto" }), /人工调整/);
  });
});

describe("身份形状", () => {
  it("销售身份必须挂销售档案；总部不挂城市", async () => {
    const [u] = await db.select().from(appUser).limit(1);
    await rejects(db.insert(userRole).values({ userId: u!.id, role: "sales", cityId: 1 }), /user_role_shape_ck/);
    await rejects(db.insert(userRole).values({ userId: u!.id, role: "hq_admin", cityId: 1 }), /user_role_shape_ck/);
  });
});
