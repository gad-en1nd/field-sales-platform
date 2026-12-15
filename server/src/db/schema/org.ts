import { sql } from "drizzle-orm";
import {
  boolean, check, date, index, integer, jsonb, pgTable, smallint, text, uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  AUDIT_ACTION, CITY_STATUS, HANDOVER_MODE, HANDOVER_STATUS, ROLES, SALES_STATUS, USER_STATUS,
} from "../../domain/enums.ts";
import { createdAt, createdBy, id, oneOf, ref, ts } from "./common.ts";

/** 一座城。已建城市都建，只有示例上线 */
export const city = pgTable("city", {
  id: id(),
  code: text("code").notNull().unique(), // SL
  name: text("name").notNull(),
  adcode: text("adcode").notNull().unique(),
  status: text("status").notNull().default("未上线"),
  createdAt: createdAt(),
}, (t) => [check("city_status_ck", oneOf("status", CITY_STATUS))]);

/** 一个区县，片区最小单元。区界 GCJ-02，抽稀约 30 米，存成 [[ [lng,lat], ... ], ...] 多个环 */
export const district = pgTable("district", {
  id: id(),
  code: text("code").notNull().unique(), // SL-D-999102
  cityId: ref("city_id").notNull().references(() => city.id),
  name: text("name").notNull(),
  adcode: text("adcode").notNull().unique(),
  center: jsonb("center").$type<[number, number]>(),
  areaKm2: integer("area_km2"),
  boundary: jsonb("boundary").$type<[number, number][][]>().notNull(),
  boundaryMonth: text("boundary_month").notNull(),
  createdAt: createdAt(),
}, (t) => [index("district_city_idx").on(t.cityId)]);

/** 一个账号：一人一个手机号。身份挂在 user_role 上，可以多个 */
export const appUser = pgTable("app_user", {
  id: id(),
  code: text("code").notNull().unique(), // U-000001
  name: text("name").notNull(),
  phone: text("phone").unique(), // 只有已删除的账号是空的，号码腾出来可以再开号
  status: text("status").notNull().default("在职"),
  disabledAt: ts("disabled_at"),
  deletedAt: ts("deleted_at"),
  isTest: boolean("is_test").notNull().default(false), // 测试账号，只在测试环境能登录
  createdAt: createdAt(),
  createdBy: createdBy(),
}, () => [
  check("app_user_status_ck", oneOf("status", USER_STATUS)),
  check("app_user_phone_ck", sql`(status = '已删除' and phone is null) or phone ~ '^1[0-9]{10}$'`),
]);

/** 销售档案：先建档、后开号。没开号的能挂片区、排计划，不能登录打卡 */
export const salesperson = pgTable("salesperson", {
  id: id(),
  code: text("code").notNull().unique(), // SL-P-001
  cityId: ref("city_id").notNull().references(() => city.id),
  name: text("name").notNull(),
  color: text("color"),
  avatarChar: text("avatar_char"),
  status: text("status").notNull().default("在职"),
  leftAt: ts("left_at"),
  deletedAt: ts("deleted_at"),
  createdAt: createdAt(),
  createdBy: createdBy(),
}, () => [check("salesperson_status_ck", oneOf("status", SALES_STATUS))]);

/**
 * 账号的一个身份。销售身份挂一份销售档案（= 开号）；城市运营每座城一行；总部管理员 city_id 为空。
 * 登录后选身份，每次请求按选中的身份判权限。
 */
export const userRole = pgTable("user_role", {
  id: id(),
  userId: ref("user_id").notNull().references(() => appUser.id),
  role: text("role").notNull(),
  cityId: ref("city_id").references(() => city.id),
  salespersonId: ref("salesperson_id").references(() => salesperson.id),
  validFrom: ts("valid_from").notNull().defaultNow(),
  validTo: ts("valid_to"),
  createdAt: createdAt(),
  createdBy: createdBy(),
}, (t) => [
  check("user_role_role_ck", oneOf("role", ROLES)),
  check("user_role_shape_ck", sql`
    (role = 'hq_admin' and city_id is null and salesperson_id is null)
    or (role = 'city_ops' and city_id is not null and salesperson_id is null)
    or (role = 'sales' and city_id is not null and salesperson_id is not null)`),
  // 一份销售档案同时只挂一个账号
  uniqueIndex("user_role_sales_open_uq").on(t.salespersonId).where(sql`valid_to is null and salesperson_id is not null`),
  index("user_role_user_idx").on(t.userId),
]);

/** 某区县某段时间归谁。同区县时间段不重叠（整区分配），约束写在 drizzle/0001_rules.sql */
export const districtOwner = pgTable("district_owner", {
  id: id(),
  districtId: ref("district_id").notNull().references(() => district.id),
  salespersonId: ref("salesperson_id").notNull().references(() => salesperson.id),
  validFrom: ts("valid_from").notNull(),
  validTo: ts("valid_to"),
  handoverId: ref("handover_id"),
  createdAt: createdAt(),
  createdBy: createdBy(),
}, (t) => [
  check("district_owner_range_ck", sql`valid_to is null or valid_to > valid_from`),
  index("district_owner_sp_idx").on(t.salespersonId),
]);

/** 一次改负责人 */
export const handover = pgTable("handover", {
  id: id(),
  code: text("code").notNull().unique(),
  districtId: ref("district_id").notNull().references(() => district.id),
  fromSpId: ref("from_sp_id").references(() => salesperson.id),
  toSpId: ref("to_sp_id").references(() => salesperson.id), // 空 = 改为未分配
  mode: text("mode").notNull(),
  effectiveAt: ts("effective_at").notNull(),
  status: text("status").notNull().default("待生效"),
  movedCards: integer("moved_cards").notNull().default(0),
  note: text("note"),
  operatorId: ref("operator_id").references(() => appUser.id),
  cancelledAt: ts("cancelled_at"),
  cancelledBy: ref("cancelled_by").references(() => appUser.id),
  createdAt: createdAt(),
}, () => [
  check("handover_mode_ck", oneOf("mode", HANDOVER_MODE)),
  check("handover_status_ck", oneOf("status", HANDOVER_STATUS)),
]);

/** 某人某周每天的名额 */
export const quota = pgTable("quota", {
  id: id(),
  salespersonId: ref("salesperson_id").notNull().references(() => salesperson.id),
  weekMonday: date("week_monday").notNull(),
  d1: smallint("d1").notNull(), d2: smallint("d2").notNull(), d3: smallint("d3").notNull(),
  d4: smallint("d4").notNull(), d5: smallint("d5").notNull(), d6: smallint("d6").notNull(), d7: smallint("d7").notNull(),
  createdAt: createdAt(),
  createdBy: createdBy(),
}, (t) => [
  uniqueIndex("quota_sp_week_uq").on(t.salespersonId, t.weekMonday),
  check("quota_monday_ck", sql`extract(isodow from week_monday) = 1`),
]);

/** 密码：运营设初始密码、输错锁定。首登不再强制改，本人可在头像菜单里自己改；must_change 留着备用，新号一律 false */
export const authPassword = pgTable("auth_password", {
  userId: ref("user_id").primaryKey().references(() => appUser.id),
  passwordHash: text("password_hash").notNull(),
  mustChange: boolean("must_change").notNull().default(false),
  failedCount: integer("failed_count").notNull().default(0),
  lockedUntil: ts("locked_until"),
  setBy: ref("set_by").references(() => appUser.id),
  setAt: ts("set_at").notNull().defaultNow(),
});

/** 登录会话：库里只存令牌的哈希；保持 session_days 天，停用账号立即失效 */
export const authSession = pgTable("auth_session", {
  id: id(),
  userId: ref("user_id").notNull().references(() => appUser.id),
  tokenHash: text("token_hash").notNull().unique(),
  activeRoleId: ref("active_role_id").references(() => userRole.id),
  createdAt: createdAt(),
  expiresAt: ts("expires_at").notNull(),
  lastSeenAt: ts("last_seen_at"),
  revokedAt: ts("revoked_at"),
  userAgent: text("user_agent"),
}, (t) => [index("auth_session_user_idx").on(t.userId)]);

/** 阈值与规则：后台可配、按版本存；计划、信号记下用的哪一版 */
export const setting = pgTable("setting", {
  id: id(),
  key: text("key").notNull(),
  version: integer("version").notNull(),
  value: jsonb("value").notNull(),
  note: text("note"),
  validFrom: ts("valid_from").notNull().defaultNow(),
  setBy: ref("set_by").references(() => appUser.id),
}, (t) => [uniqueIndex("setting_key_version_uq").on(t.key, t.version)]);

/** 操作日志：只记改动，不记查看；只追加 */
export const auditLog = pgTable("audit_log", {
  id: id(),
  at: ts("at").notNull().defaultNow(),
  actorUserId: ref("actor_user_id").references(() => appUser.id),
  actorRoleId: ref("actor_role_id").references(() => userRole.id),
  cityId: ref("city_id").references(() => city.id),
  tableName: text("table_name").notNull(),
  rowId: text("row_id").notNull(),
  action: text("action").notNull(),
  before: jsonb("before"),
  after: jsonb("after"),
  note: text("note"),
}, (t) => [
  check("audit_action_ck", oneOf("action", AUDIT_ACTION)),
  index("audit_city_idx").on(t.cityId, t.id),
  index("audit_row_idx").on(t.tableName, t.rowId),
  index("audit_actor_table_action_at_idx").on(t.actorUserId, t.tableName, t.action, t.at),
]);
