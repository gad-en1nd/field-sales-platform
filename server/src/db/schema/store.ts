import { sql } from "drizzle-orm";
import {
  boolean, check, date, index, integer, jsonb, numeric, pgTable, primaryKey, real, text, unique, uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  AUTO_MANUAL, BIZ_TYPE, OFFLINE_REASON, REPORT_RESULT, STORE_SCALE, STORE_SOURCE, STORE_STATUS,
  TAG_MONTH_SOURCE, VISIT_TAG_KEYS,
} from "../../domain/enums.ts";
import { createdAt, createdBy, id, monthCheck, oneOf, oneOfOrNull, ref, ts } from "./common.ts";
import { appUser, city, district, salesperson, userRole } from "./org.ts";

/**
 * 一家店（自有编号）。区县按高德写的区县；首次出现月按采集日期。
 * 电话、营业时间、评分这些会变的放在 store_month。
 */
export const store = pgTable("store", {
  id: id(),
  code: text("code").notNull().unique(), // SL-S-000123
  cityId: ref("city_id").notNull().references(() => city.id),
  districtId: ref("district_id").references(() => district.id),
  /** 外地店：收货在外地的客户人工高德匹配进来的，记高德所在城市（如“邻川市”）；空 = 本城。不进地图、门店列表、计划和月度比对 */
  outsideCity: text("outside_city"),
  name: text("name").notNull(),
  brandKey: text("brand_key"),
  bizType: text("biz_type"), // 空 = 不在泛咖啡三类（匹配时补进来的已合作门店）
  address: text("address").notNull().default(""),
  lng: numeric("lng", { precision: 10, scale: 6, mode: "number" }).notNull(), // GCJ-02
  lat: numeric("lat", { precision: 10, scale: 6, mode: "number" }).notNull(),
  source: text("source").notNull(),
  status: text("status").notNull().default("在营"),
  offlineReason: text("offline_reason"),
  offlineAt: ts("offline_at"),
  firstSeenMonth: text("first_seen_month").notNull(),
  lastSeenMonth: text("last_seen_month").notNull(),
  scale: text("scale").notNull().default("单店"),
  createdAt: createdAt(),
  createdBy: createdBy(),
}, (t) => [
  check("store_biz_ck", oneOfOrNull("biz_type", BIZ_TYPE)),
  check("store_source_ck", oneOf("source", STORE_SOURCE)),
  check("store_status_ck", oneOf("status", STORE_STATUS)),
  check("store_offline_ck", oneOfOrNull("offline_reason", OFFLINE_REASON)),
  check("store_scale_ck", oneOf("scale", STORE_SCALE)),
  check("store_first_month_ck", monthCheck("first_seen_month")),
  check("store_last_month_ck", monthCheck("last_seen_month")),
  index("store_city_idx").on(t.cityId),
  index("store_district_idx").on(t.districtId),
]);

/** 门店↔高德 POI。换 ID 时旧行关闭、新行打开 */
export const storePoi = pgTable("store_poi", {
  id: id(),
  storeId: ref("store_id").notNull().references(() => store.id),
  poiId: text("poi_id").notNull(),
  validFrom: date("valid_from").notNull(),
  validTo: date("valid_to"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("store_poi_open_poi_uq").on(t.poiId).where(sql`valid_to is null`),
  uniqueIndex("store_poi_open_store_uq").on(t.storeId).where(sql`valid_to is null`),
]);

/** 某家店某月高德上的样子；月度比对比相邻两月 */
export const storeMonth = pgTable("store_month", {
  storeId: ref("store_id").notNull().references(() => store.id),
  month: text("month").notNull(),
  name: text("name").notNull(),
  tel: text("tel"),
  hours: text("hours"),
  typecode: text("typecode"),
  rating: real("rating"),
  cost: integer("cost"),
  photoCount: integer("photo_count").notNull().default(0),
  paused: boolean("paused").notNull().default(false),
  collectedOn: date("collected_on").notNull(),
}, (t) => [primaryKey({ columns: [t.storeId, t.month] }), check("store_month_month_ck", monthCheck("month"))]);

/** 一次销售上报新店。门店先建为“待审核” */
export const storeReport = pgTable("store_report", {
  id: id(),
  code: text("code").notNull().unique(),
  storeId: ref("store_id").notNull().references(() => store.id),
  reporterUserId: ref("reporter_user_id").references(() => appUser.id),
  reporterRoleId: ref("reporter_role_id").references(() => userRole.id),
  reporterSpId: ref("reporter_sp_id").notNull().references(() => salesperson.id),
  reportedAt: ts("reported_at").notNull().defaultNow(),
  clientId: text("client_id").unique(), // 前端幂等键
  reviewerId: ref("reviewer_id").references(() => appUser.id),
  result: text("result"),
  reviewedAt: ts("reviewed_at"),
  note: text("note"),
}, () => [check("store_report_result_ck", oneOfOrNull("result", REPORT_RESULT))]);

/** 品牌组：运营可改名、可调整成员 */
export const brandGroup = pgTable("brand_group", {
  id: id(),
  cityId: ref("city_id").notNull().references(() => city.id),
  name: text("name").notNull(),
  nameSource: text("name_source").notNull().default("auto"),
  brandKey: text("brand_key"),
  createdAt: createdAt(),
  createdBy: createdBy(),
}, () => [check("brand_group_src_ck", oneOf("name_source", AUTO_MANUAL))]);

/** 门店属于哪个品牌组；人工调整优先，月度重采不冲掉 */
export const storeBrand = pgTable("store_brand", {
  id: id(),
  storeId: ref("store_id").notNull().references(() => store.id),
  brandGroupId: ref("brand_group_id").notNull().references(() => brandGroup.id),
  source: text("source").notNull().default("auto"),
  validFrom: ts("valid_from").notNull().defaultNow(),
  validTo: ts("valid_to"),
  createdBy: createdBy(),
}, (t) => [
  check("store_brand_src_ck", oneOf("source", AUTO_MANUAL)),
  uniqueIndex("store_brand_open_uq").on(t.storeId).where(sql`valid_to is null`),
  index("store_brand_group_idx").on(t.brandGroupId),
]);

/** 牛奶品牌字典 */
export const milkBrand = pgTable("milk_brand", {
  id: id(),
  cityId: ref("city_id").references(() => city.id), // 空值是开城预置
  name: text("name").notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  sort: integer("sort").notNull().default(0),
  deletedAt: ts("deleted_at"),
  createdAt: createdAt(),
  createdBy: createdBy(),
}, (t) => [unique("milk_brand_city_name_uq").on(t.cityId, t.name).nullsNotDistinct()]);

/** 销售跑店来源的标签：需求、意向、进货渠道。取最近一次 */
export const storeTag = pgTable("store_tag", {
  id: id(),
  storeId: ref("store_id").notNull().references(() => store.id),
  tagKey: text("tag_key").notNull(),
  value: jsonb("value").notNull(),
  source: text("source").notNull().default("sales_visit"),
  sourceCheckinId: ref("source_checkin_id"),
  asOf: ts("as_of").notNull(),
}, (t) => [
  check("store_tag_key_ck", oneOf("tag_key", VISIT_TAG_KEYS)),
  check("store_tag_src_ck", sql`source = 'sales_visit'`),
  index("store_tag_store_idx").on(t.storeId, t.tagKey, t.asOf),
]);

/** 账本和高德算出的标签，每月存一份 */
export const storeTagMonth = pgTable("store_tag_month", {
  storeId: ref("store_id").notNull().references(() => store.id),
  month: text("month").notNull(),
  tagKey: text("tag_key").notNull(),
  value: jsonb("value").notNull(),
  source: text("source").notNull(),
}, (t) => [
  primaryKey({ columns: [t.storeId, t.month, t.tagKey] }),
  check("store_tag_month_src_ck", oneOf("source", TAG_MONTH_SOURCE)),
  check("store_tag_month_month_ck", monthCheck("month")),
]);

/** 门店档案缓存：可随时由打卡重算，以打卡为准 */
export const storeProfile = pgTable("store_profile", {
  storeId: ref("store_id").primaryKey().references(() => store.id),
  data: jsonb("data").notNull(),
  computedAt: ts("computed_at").notNull().defaultNow(),
});
