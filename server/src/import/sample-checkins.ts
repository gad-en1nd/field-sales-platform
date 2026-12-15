import { and, eq, like, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { config } from "../config.ts";
import { createDb, type Db } from "../db/client.ts";
import { checkin, district, plan, planItem, salesperson, store, userRole } from "../db/schema/index.ts";
import { mondayAt, ymd } from "../domain/week.ts";
import { isMain } from "../main-guard.ts";

/**
 * 示意打卡：给运营端复核、日报页在开发库里有东西可看，销售端接上前用。
 * 编号统一 SL-K-X…，只在测试环境建；`--remove` 删掉（打卡表禁删，这里临时关触发器，要超级用户）。
 * 另建销售甲本周的一份示意计划（卡的 reason 以“示意”开头），日报周报的“每人每天”有东西可看；排计划引擎接上前用，`--remove` 一起删。
 */
const SAMPLES = [
  { district: "示例东区", hoursAgo: 2, m: 40, acc: 18, flags: [], result: "meet_yes", note: "老板说下周试一箱", answers: { contact_name: "王老板", contact: "已加微信", milk: ["示例奶二"], vol: "6–10 箱", need: ["价格", "试用装"] } },
  { district: "示例东区", hoursAgo: 5, m: 640, acc: 18, flags: ["距离异常"], result: "absent", note: "店门关着，电话没人接", answers: {} },
  { district: "示例南区", hoursAgo: 26, m: null, acc: null, flags: ["无定位"], result: "meet_no", note: "老板说现在用的奶够了", answers: { contact_name: "李店长", milk: ["示例奶三"], src: "经销商" } },
  { district: "示例南区", hoursAgo: 28, m: 90, acc: 240, flags: ["定位不准"], result: "follow", note: "", answers: { contact_name: "陈姐" } },
  { district: "示例东区", hoursAgo: 24 * 8, m: 1500, acc: 25, flags: ["距离异常", "行程异常"], result: "absent", note: "", answers: {} },
] as const;

export async function seedSampleCheckins(db: Db) {
  if (!config.allowTestAccounts) throw new Error("正式环境不建示意打卡");
  const [sp] = await db.select().from(salesperson).where(eq(salesperson.name, "销售甲"));
  const [role] = await db.select().from(userRole).where(eq(userRole.salespersonId, sp!.id));
  if (!role) throw new Error("销售甲还没开号，先跑 seed:test-accounts");
  let n = 0;
  for (const [i, x] of SAMPLES.entries()) {
    const code = `SL-K-X${String(i + 1).padStart(6, "0")}`;
    const [dup] = await db.select({ id: checkin.id }).from(checkin).where(eq(checkin.code, code));
    if (dup) continue;
    const [s] = await db.select().from(store).innerJoin(district, eq(district.id, store.districtId))
      .where(and(eq(district.name, x.district), eq(store.status, "在营"))).offset(10 + i * 7).limit(1);
    const st = s!.store, t = new Date(Date.now() - x.hoursAgo * 3600_000);
    const off = x.m == null ? null : x.m / 111000; // 往北偏 m 米
    await db.insert(checkin).values({
      code, clientId: randomUUID(), storeId: st.id, salespersonId: sp!.id, userId: role.userId, deviceTime: t, serverTime: t,
      lng: off == null ? null : st.lng, lat: off == null ? null : st.lat! + off, accuracyM: x.acc, distanceM: x.m, inPlan: i % 2 === 0,
      reviewFlags: [...x.flags], reviewStatus: x.flags.length ? "待复核" : "无需", result: x.result, note: x.note || null, answers: x.answers,
    });
    n++;
  }
  await seedSamplePlan(db, sp!.id);
  return n;
}

/** 本周示意计划：打卡过的店排在打卡前一两天，另补几家没跑的（① ② ③ ⑤ 各有） */
async function seedSamplePlan(db: Db, spId: number) {
  const monday = ymd(mondayAt());
  const [has] = await db.select().from(plan).where(and(eq(plan.salespersonId, spId), eq(plan.weekMonday, monday)));
  if (has) return;
  const [p] = await db.insert(plan).values({ salespersonId: spId, weekMonday: monday, status: "已发布", publishedAt: mondayAt() }).returning();
  const cs = await db.select().from(checkin).where(and(like(checkin.code, "SL-K-X%"), sql`${checkin.deviceTime} >= ${mondayAt()}`));
  const lanes = ["1", "2", "3", "5"];
  const rows: (typeof planItem.$inferInsert)[] = cs.map((c, i) => {
    const wd = ((new Date(c.deviceTime.getTime() + 8 * 3600_000).getUTCDay() + 6) % 7) + 1;
    return { planId: p!.id, storeId: c.storeId, lane: lanes[i % 4]!, weekday: Math.max(1, wd - (i % 2)), reason: `示意：${["断档 12 天", "用奶低于同城中位数", "同品牌已合作 2 家", "画像相似"][i % 4]}`,
      status: c.reviewStatus === "驳回" ? "待拜访" : c.reviewStatus === "待复核" ? "已打卡·待复核" : "已打卡" };
  });
  const extra = await db.select({ id: store.id }).from(store).innerJoin(district, eq(district.id, store.districtId))
    .where(and(eq(district.name, "示例南区"), eq(store.status, "在营"))).offset(60).limit(8);
  extra.forEach((s, i) => rows.push({ planId: p!.id, storeId: s.id, lane: lanes[i % 4]!, weekday: (i % 5) + 1, reason: `示意：${["断档 9 天", "用量下滑 40%", "同品牌已合作 1 家", "画像相似"][i % 4]}` }));
  await db.insert(planItem).values(rows);
}

export async function removeSampleCheckins(db: Db) {
  return db.transaction(async (t) => {
    await t.execute(sql`set local session_replication_role = replica`);
    const r = await t.delete(checkin).where(like(checkin.code, "SL-K-X%")).returning({ id: checkin.id });
    const its = await t.delete(planItem).where(like(planItem.reason, "示意%")).returning({ planId: planItem.planId });
    for (const id of new Set(its.map((x) => x.planId))) {
      const [left] = await t.select({ id: planItem.id }).from(planItem).where(eq(planItem.planId, id)).limit(1);
      if (!left) await t.delete(plan).where(eq(plan.id, id));
    }
    return r.length;
  });
}

if (isMain(import.meta.url)) {
  const { db, pool } = createDb();
  try {
    if (process.argv.includes("--remove")) console.log(`删掉示意打卡 ${await removeSampleCheckins(db)} 条`);
    else console.log(`建了示意打卡 ${await seedSampleCheckins(db)} 条`);
  } finally { await pool.end(); }
}
