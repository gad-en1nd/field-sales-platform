import { sql } from "drizzle-orm";
import {
  boolean, check, date, index, integer, jsonb, numeric, pgTable, primaryKey, real, smallint, text, unique, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import {
  CHANGE_KIND, CONFIRM_STATUS, COOLDOWN_REASON, ITEM_SOURCE, ITEM_STATUS, PHOTO_SOURCE, PLAN_STATUS, SALES_EDIT, RECORDING_STATUS,
  REVIEW_FLAGS, REVIEW_STATUS, SETTLE_RESULT, WEEK_REPORT_SCOPE,
} from "../../domain/enums.ts";
import { createdAt, createdBy, id, monthCheck, oneOf, oneOfOrNull, ref, ts } from "./common.ts";
import { customer } from "./ledger.ts";
import { appUser, city, handover, salesperson, userRole } from "./org.ts";
import { store, storeReport } from "./store.ts";

const coord = (name: string) => numeric(name, { precision: 10, scale: 6, mode: "number" });

/** 某人某周的计划 */
export const plan = pgTable("plan", {
  id: id(),
  salespersonId: ref("salesperson_id").notNull().references(() => salesperson.id),
  weekMonday: date("week_monday").notNull(),
  status: text("status").notNull().default("草稿"),
  publishedAt: ts("published_at"),
  routeSorted: boolean("route_sorted").notNull().default(false),
  ruleVersions: jsonb("rule_versions").$type<Record<string, number>>(),
  createdAt: createdAt(),
  createdBy: createdBy(),
}, (t) => [
  check("plan_status_ck", oneOf("status", PLAN_STATUS)),
  check("plan_monday_ck", sql`extract(isodow from week_monday) = 1`),
  uniqueIndex("plan_sp_week_uq").on(t.salespersonId, t.weekMonday),
]);

/** 一张卡。只挂门店 */
export const planItem = pgTable("plan_item", {
  id: id(),
  planId: ref("plan_id").notNull().references(() => plan.id),
  storeId: ref("store_id").notNull().references(() => store.id),
  lane: text("lane").notNull(),
  reason: text("reason"),
  weekday: smallint("weekday"),
  seq: integer("seq"),
  source: text("source").notNull().default("系统"),
  /** 销售自己加的（source 同时是“手动”）或挪过的；运营端标“销售添加 / 销售挪动” */
  salesEdit: text("sales_edit"),
  handoverId: ref("handover_id").references(() => handover.id),
  fromSpId: ref("from_sp_id").references(() => salesperson.id),
  carriedFromItemId: ref("carried_from_item_id"),
  status: text("status").notNull().default("待拜访"),
  invalidReason: text("invalid_reason"),
  settleResult: text("settle_result"),
  settledAt: ts("settled_at"),
  createdAt: createdAt(),
  createdBy: createdBy(),
}, (t) => [
  check("plan_item_source_ck", oneOf("source", ITEM_SOURCE)),
  check("plan_item_sales_edit_ck", oneOfOrNull("sales_edit", SALES_EDIT)),
  check("plan_item_status_ck", oneOf("status", ITEM_STATUS)),
  check("plan_item_settle_ck", oneOfOrNull("settle_result", SETTLE_RESULT)),
  check("plan_item_weekday_ck", sql`weekday is null or weekday between 1 and 7`),
  index("plan_item_plan_idx").on(t.planId),
  index("plan_item_store_idx").on(t.storeId),
]);

/** 一条跳过（负反馈） */
export const skip = pgTable("skip", {
  id: id(),
  storeId: ref("store_id").notNull().references(() => store.id),
  weekMonday: date("week_monday").notNull(),
  planItemId: ref("plan_item_id").references(() => planItem.id),
  operatorId: ref("operator_id").references(() => appUser.id),
  at: ts("at").notNull().defaultNow(),
});

/** 清单模板：按版本存，打卡记下用的哪一版 */
export const formTemplate = pgTable("form_template", {
  id: id(),
  version: integer("version").notNull().unique(),
  fields: jsonb("fields").notNull(),
  enabledAt: ts("enabled_at").notNull().defaultNow(),
  createdBy: createdBy(),
});

/**
 * 一次打卡。只追加：不能删，手机时间、服务器时间、位置不能改（触发器见 drizzle/0001_rules.sql）。
 * 称呼、联系方式在 answers 里；门店流失 / 下线满 contact_purge_years 年打码，记 contact_purged_at（唯一例外）。
 */
export const checkin = pgTable("checkin", {
  id: id(),
  code: text("code").notNull().unique(), // SL-K-0000001
  clientId: uuid("client_id").notNull().unique(), // 前端幂等键：重复提交返回同一条
  storeId: ref("store_id").notNull().references(() => store.id),
  salespersonId: ref("salesperson_id").notNull().references(() => salesperson.id),
  userId: ref("user_id").notNull().references(() => appUser.id),
  deviceTime: ts("device_time").notNull(),
  serverTime: ts("server_time").notNull().defaultNow(),
  lng: coord("lng"), lat: coord("lat"), // GCJ-02
  rawLng: coord("raw_lng"), rawLat: coord("raw_lat"), // 浏览器原值
  rawCrs: text("raw_crs"),
  accuracyM: real("accuracy_m"),
  distanceM: real("distance_m"),
  inPlan: boolean("in_plan").notNull().default(false),
  planItemId: ref("plan_item_id").references(() => planItem.id),
  reviewFlags: text("review_flags").array().notNull().default(sql`'{}'::text[]`),
  reviewStatus: text("review_status").notNull().default("无需"),
  reviewerId: ref("reviewer_id").references(() => appUser.id),
  reviewedAt: ts("reviewed_at"),
  rejectReason: text("reject_reason"),
  rejectRevoked: boolean("reject_revoked").notNull().default(false),
  result: text("result"),
  gapReason: text("gap_reason"),
  promisedDate: date("promised_date"),
  note: text("note"),
  formTemplateId: ref("form_template_id").references(() => formTemplate.id),
  answers: jsonb("answers").$type<Record<string, unknown>>().notNull().default({}),
  mergedIntoId: ref("merged_into_id"),
  contactPurgedAt: ts("contact_purged_at"),
  /** 手机时钟比服务器快多少毫秒（上次联网时量的）；偏差大要不要进待复核待定，先只记下 */
  clockSkewMs: integer("clock_skew_ms"),
}, (t) => [
  check("checkin_review_ck", oneOf("review_status", REVIEW_STATUS)),
  check("checkin_flags_ck", sql.raw(`review_flags <@ array[${REVIEW_FLAGS.map((f) => `'${f}'`).join(", ")}]::text[]`)),
  index("checkin_store_idx").on(t.storeId, t.serverTime),
  index("checkin_sp_idx").on(t.salespersonId, t.serverTime),
  index("checkin_review_idx").on(t.reviewStatus),
]);

/** 当天改结果、备注、清单；只追加 */
export const checkinEdit = pgTable("checkin_edit", {
  id: id(),
  checkinId: ref("checkin_id").notNull().references(() => checkin.id),
  field: text("field").notNull(),
  oldValue: jsonb("old_value"),
  newValue: jsonb("new_value"),
  at: ts("at").notNull().defaultNow(),
  byUserId: ref("by_user_id").notNull().references(() => appUser.id),
}, (t) => [index("checkin_edit_checkin_idx").on(t.checkinId)]);

/** 照片直传许可及消费状态。 */
export const photoUpload = pgTable("photo_upload", {
  id: uuid("id").primaryKey(),
  environment: text("environment").notNull(),
  objectKey: text("object_key").notNull().unique(),
  cityId: ref("city_id").notNull().references(() => city.id),
  userId: ref("user_id").notNull().references(() => appUser.id),
  roleId: ref("role_id").notNull().references(() => userRole.id),
  salespersonId: ref("salesperson_id").notNull().references(() => salesperson.id),
  purpose: text("purpose").notNull(),
  storeId: ref("store_id").references(() => store.id),
  reportClientId: uuid("report_client_id"),
  expiresAt: ts("expires_at").notNull(),
  status: text("status").notNull().default("pending"),
}, (t) => [
  check("photo_upload_status_ck", oneOf("status", ["pending", "consumed"])),
  check("photo_upload_target_ck", sql`(purpose = 'checkin' and store_id is not null and report_client_id is null)
    or (purpose = 'store_report' and store_id is null and report_client_id is not null)`),
  index("photo_upload_expiry_idx").on(t.status, t.expiresAt),
]);

/** 一张门头照。文件在 OSS；到期只删文件、留记录 */
export const photo = pgTable("photo", {
  id: id(),
  checkinId: ref("checkin_id").references(() => checkin.id),
  storeReportId: ref("store_report_id").references(() => storeReport.id),
  objectKey: text("object_key").notNull().unique(),
  takenAt: ts("taken_at").notNull(),
  /** 拍摄时间是否可信：false = 系统相机 / 相册给的照片读不到拍摄时间，taken_at 记的是打卡时间 */
  takenAtKnown: boolean("taken_at_known").notNull().default(true),
  source: text("source"),
  sizeBytes: integer("size_bytes"),
  expiresOn: date("expires_on").notNull(), // 触发器以拍摄和入库中较晚的日期起算
  deletedAt: ts("deleted_at"),
  createdAt: createdAt(),
}, () => [check("photo_owner_ck", sql`num_nonnulls(checkin_id, store_report_id) = 1`), check("photo_source_ck", oneOfOrNull("source", PHOTO_SOURCE))]);

/** 一段录音。分段直传，收齐后转码 */
export const recording = pgTable("recording", {
  id: id(),
  clientId: uuid("client_id").notNull().unique(),
  storeId: ref("store_id").notNull().references(() => store.id),
  salespersonId: ref("salesperson_id").notNull().references(() => salesperson.id),
  checkinId: ref("checkin_id").references(() => checkin.id),
  visitDate: date("visit_date").notNull(),
  startedAt: ts("started_at").notNull(),
  durationS: integer("duration_s"),
  sizeBytes: integer("size_bytes"),
  format: text("format"),
  status: text("status").notNull().default("录制中"),
  interrupted: boolean("interrupted").notNull().default(false),
  segCount: integer("seg_count").notNull().default(0),
  objectKey: text("object_key"),
  transcript: text("transcript"),
  expiresOn: date("expires_on").notNull(), // 触发器以录制和入库中较晚的日期起算
  deletedAt: ts("deleted_at"),
  createdAt: createdAt(),
}, (t) => [
  check("recording_status_ck", oneOf("status", RECORDING_STATUS)),
  index("recording_store_idx").on(t.storeId),
  index("recording_sp_idx").on(t.salespersonId),
]);

/** 某家店到哪天前不再推；由打卡算出，驳回时撤销 */
export const cooldown = pgTable("cooldown", {
  id: id(),
  storeId: ref("store_id").notNull().references(() => store.id),
  until: date("until").notNull(),
  reason: text("reason").notNull(),
  sourceCheckinId: ref("source_checkin_id").references(() => checkin.id),
  revokedAt: ts("revoked_at"),
  createdAt: createdAt(),
}, (t) => [check("cooldown_reason_ck", oneOf("reason", COOLDOWN_REASON)), index("cooldown_store_idx").on(t.storeId)]);

/** 某人某天：到点冻结 */
export const dayLog = pgTable("day_log", {
  salespersonId: ref("salesperson_id").notNull().references(() => salesperson.id),
  date: date("date").notNull(),
  stats: jsonb("stats"),
  note: text("note"),
  frozenAt: ts("frozen_at"),
}, (t) => [primaryKey({ columns: [t.salespersonId, t.date] })]);

/** 周报：分个人 / 全员，生成后冻结 */
export const weekReport = pgTable("week_report", {
  id: id(),
  scope: text("scope").notNull(),
  cityId: ref("city_id").notNull().references(() => city.id),
  salespersonId: ref("salesperson_id").references(() => salesperson.id),
  weekMonday: date("week_monday").notNull(),
  content: jsonb("content").notNull(),
  generatedAt: ts("generated_at").notNull().defaultNow(),
}, (t) => [
  check("week_report_scope_ck", oneOf("scope", WEEK_REPORT_SCOPE)),
  check("week_report_shape_ck", sql`(scope = '个人') = (salesperson_id is not null)`),
  unique("week_report_uq").on(t.cityId, t.weekMonday, t.scope, t.salespersonId).nullsNotDistinct(),
]);

/** 某城某月一次月度更新 */
export const monthUpdate = pgTable("month_update", {
  id: id(),
  cityId: ref("city_id").notNull().references(() => city.id),
  month: text("month").notNull(),
  steps: jsonb("steps").notNull().default({}),
  amapCalls: integer("amap_calls").notNull().default(0),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("month_update_uq").on(t.cityId, t.month), check("month_update_month_ck", monthCheck("month"))]);

/** 月度更新清单里的一条 */
export const change = pgTable("change", {
  id: id(),
  monthUpdateId: ref("month_update_id").notNull().references(() => monthUpdate.id),
  kind: text("kind").notNull(),
  storeId: ref("store_id").references(() => store.id),
  customerId: ref("customer_id").references(() => customer.id),
  before: jsonb("before"),
  after: jsonb("after"),
  confirmStatus: text("confirm_status").notNull().default("无需"),
  confirmedBy: ref("confirmed_by").references(() => appUser.id),
  confirmedAt: ts("confirmed_at"),
}, (t) => [
  check("change_kind_ck", oneOf("kind", CHANGE_KIND)),
  check("change_confirm_ck", oneOf("confirm_status", CONFIRM_STATUS)),
  index("change_mu_idx").on(t.monthUpdateId),
]);
