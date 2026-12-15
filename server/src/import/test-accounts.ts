import { eq } from "drizzle-orm";
import { hashPassword, passwordProblem } from "../auth/password.ts";
import { config } from "../config.ts";
import { createDb, type Db } from "../db/client.ts";
import { appUser, authPassword, city, salesperson, userRole } from "../db/schema/index.ts";
import { nextCode } from "../domain/codes.ts";
import { isMain } from "../main-guard.ts";

/**
 * 测试账号：三种身份各一个、两位销售各挂一个，固定密码、不用首登改。
 * 只在测试环境建；正式环境既不能建，也登录不了（is_test，见 auth.ts）。真实账号由总部在后台开。
 * 手机号用 100 开头的假号码（不是真实号段）。密码从环境变量 TEST_ACCOUNT_PASSWORD 读，不进仓库、不打印。
 */
export const TEST_ACCOUNTS = [
  { phone: "10000000001", name: "测试·总部管理员", roles: [{ role: "hq_admin" as const }] },
  { phone: "10000000002", name: "测试·城市运营", roles: [{ role: "city_ops" as const, city: "SL" }] },
  { phone: "10000000003", name: "测试·销售甲", roles: [{ role: "sales" as const, salesperson: "销售甲" }] },
  { phone: "10000000004", name: "测试·直管", roles: [{ role: "sales" as const, salesperson: "总部直管" }] },
];

export async function seedTestAccounts(db: Db, password: string) {
  if (!config.allowTestAccounts) throw new Error("正式环境不建测试账号");
  const problem = passwordProblem(password);
  if (problem) throw new Error(`TEST_ACCOUNT_PASSWORD 不合格：${problem}`);
  const hash = await hashPassword(password);
  const out: string[] = [];
  for (const t of TEST_ACCOUNTS) {
    let [u] = await db.select().from(appUser).where(eq(appUser.phone, t.phone));
    if (!u) [u] = await db.insert(appUser).values({ code: await nextCode(db, "user"), name: t.name, phone: t.phone, isTest: true }).returning();
    await db.insert(authPassword).values({ userId: u!.id, passwordHash: hash, mustChange: false })
      .onConflictDoUpdate({ target: authPassword.userId, set: { passwordHash: hash, mustChange: false, failedCount: 0, lockedUntil: null } });
    const have = await db.select().from(userRole).where(eq(userRole.userId, u!.id));
    for (const r of t.roles) {
      if (have.some((h) => h.role === r.role)) continue;
      if (r.role === "hq_admin") await db.insert(userRole).values({ userId: u!.id, role: "hq_admin" });
      else if (r.role === "city_ops") {
        const [c] = await db.select().from(city).where(eq(city.code, r.city));
        await db.insert(userRole).values({ userId: u!.id, role: "city_ops", cityId: c!.id });
      } else {
        const [sp] = await db.select().from(salesperson).where(eq(salesperson.name, r.salesperson));
        if (!sp) throw new Error(`先跑 seed:org，没有销售档案 ${r.salesperson}`);
        await db.insert(userRole).values({ userId: u!.id, role: "sales", cityId: sp.cityId, salespersonId: sp.id });
      }
    }
    out.push(`${u!.code} ${t.name} ${t.phone}`);
  }
  return out;
}

if (isMain(import.meta.url)) {
  const pw = process.env.TEST_ACCOUNT_PASSWORD;
  if (!pw) throw new Error("先设环境变量 TEST_ACCOUNT_PASSWORD（不回显地输入：read -s TEST_ACCOUNT_PASSWORD; export TEST_ACCOUNT_PASSWORD）");
  const { db, pool } = createDb();
  console.log((await seedTestAccounts(db, pw)).join("\n"));
  await pool.end();
}
