import { sql } from "drizzle-orm";
import {
  boolean, check, date, index, integer, jsonb, numeric, pgTable, primaryKey, text, uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  BATCH_STATUS, CUSTOMER_KIND, FIN_NOTE, JUDGED_BY, MATCH_TIER, MATCH_VERDICT, SIGNAL_KIND,
} from "../../domain/enums.ts";
import { createdAt, id, monthCheck, oneOf, oneOfOrNull, ref, ts } from "./common.ts";
import { appUser, city, salesperson } from "./org.ts";
import { store } from "./store.ts";

// 数据由账本流水线（src/ledger、import:ledger）导入。

const money = (name: string) => numeric(name, { precision: 14, scale: 2, mode: "number" });
const qty = (name: string) => numeric(name, { precision: 12, scale: 3, mode: "number" });

/**
 * 账本客户（合并后）：同收货城市、同规范名合并成一个，跨账套也合并。
 * city_id 是挂靠的城市：收货城市在已建城市里就是它，不在就挂回账套所在城市；
 * 收货城市原样存在 ship_city，以后开这座城时按它把客户搬过去。
 */
export const customer = pgTable("customer", {
  id: id(),
  code: text("code").notNull().unique(), // SL-C-00001
  cityId: ref("city_id").notNull().references(() => city.id),
  shipCity: text("ship_city").notNull(),
  shipDistrict: text("ship_district"),
  canonicalName: text("canonical_name").notNull(),
  kind: text("kind").notNull(),
  note: text("note"), // 名单上的备注，非空多为待复核
  createdAt: createdAt(),
}, (t) => [
  check("customer_kind_ck", oneOf("kind", CUSTOMER_KIND)),
  uniqueIndex("customer_ship_name_uq").on(t.shipCity, t.canonicalName),
  index("customer_city_idx").on(t.cityId),
]);

/** 账本里出现过的写法；账套记在这里 */
export const customerAlias = pgTable("customer_alias", {
  id: id(),
  customerId: ref("customer_id").notNull().references(() => customer.id),
  ledgerAccount: text("ledger_account").notNull(),
  rawName: text("raw_name").notNull(),
  firstMonth: text("first_month").notNull(),
}, (t) => [
  uniqueIndex("customer_alias_uq").on(t.ledgerAccount, t.rawName),
  check("customer_alias_month_ck", monthCheck("first_month")),
]);

/** 客户对应哪家门店；个人 / 找不到的不进计划 */
export const customerStore = pgTable("customer_store", {
  id: id(),
  customerId: ref("customer_id").notNull().references(() => customer.id),
  storeId: ref("store_id").references(() => store.id),
  verdict: text("verdict").notNull(),
  matchTier: text("match_tier"),
  judgedBy: text("judged_by").notNull(),
  judgedUserId: ref("judged_user_id").references(() => appUser.id),
  judgedAt: ts("judged_at").notNull(),
  validFrom: ts("valid_from").notNull().defaultNow(),
  validTo: ts("valid_to"),
}, (t) => [
  check("customer_store_verdict_ck", oneOf("verdict", MATCH_VERDICT)),
  check("customer_store_tier_ck", oneOfOrNull("match_tier", MATCH_TIER)),
  check("customer_store_by_ck", oneOf("judged_by", JUDGED_BY)),
  check("customer_store_shape_ck", sql`(verdict in ('已匹配', '放点')) = (store_id is not null)`),
  index("customer_store_customer_idx").on(t.customerId),
  index("customer_store_store_idx").on(t.storeId),
]);

/**
 * 示例以外各城对上了高德门店、但该城还没有门店库的判定（先存着，开城再挂）。
 * 开城采好门店库后按 poi_id 挂到门店，写进 customer_store，这里标上挂好的时间。
 */
export const customerPoiPending = pgTable("customer_poi_pending", {
  id: id(),
  customerId: ref("customer_id").notNull().references(() => customer.id),
  poiId: text("poi_id").notNull(),
  poi: jsonb("poi").notNull(), // 判定时的高德门店：店名、地址、区县、类型码、坐标（GCJ-02）、分数
  matchTier: text("match_tier"),
  judgedBy: text("judged_by").notNull(),
  judgedAt: ts("judged_at").notNull(),
  linkedAt: ts("linked_at"),
}, (t) => [
  check("customer_poi_pending_tier_ck", oneOfOrNull("match_tier", MATCH_TIER)),
  check("customer_poi_pending_by_ck", oneOf("judged_by", JUDGED_BY)),
  uniqueIndex("customer_poi_pending_uq").on(t.customerId),
]);

/** 一次导入对账单。同月同账套再导入直接覆盖账本行，批次本身留记录 */
export const importBatch = pgTable("import_batch", {
  id: id(),
  month: text("month").notNull(),
  ledgerAccount: text("ledger_account").notNull(),
  fileName: text("file_name").notNull(),
  fileSha256: text("file_sha256").notNull(),
  rows: integer("rows").notNull().default(0),
  status: text("status").notNull().default("导入中"),
  replacedBatchId: ref("replaced_batch_id"),
  sourceSystem: text("source_system").notNull().default("对账单"),
  importedBy: ref("imported_by").references(() => appUser.id),
  importedAt: ts("imported_at").notNull().defaultNow(),
}, (t) => [
  check("import_batch_status_ck", oneOf("status", BATCH_STATUS)),
  check("import_batch_month_ck", monthCheck("month")),
  uniqueIndex("import_batch_current_uq").on(t.month, t.ledgerAccount).where(sql`status = '完成'`),
]);

/** 产品：名称与分类 */
export const product = pgTable("product", {
  id: id(),
  name: text("name").notNull().unique(),
  category: text("category").notNull(),
});

/** 对账单一行（清洗后）。多存单价与成本 / 毛利；留有来源系统和源单号 */
export const ledgerLine = pgTable("ledger_line", {
  id: id(),
  batchId: ref("batch_id").notNull().references(() => importBatch.id),
  customerId: ref("customer_id").references(() => customer.id),
  ledgerAccount: text("ledger_account").notNull(),
  rawCustomerName: text("raw_customer_name").notNull(),
  shipCity: text("ship_city"), // 这一行的收货城市（区域原文不存）
  date: date("date").notNull(),
  productId: ref("product_id").references(() => product.id),
  productName: text("product_name").notNull(),
  category: text("category").notNull(), // 一级分类（并入后）
  subcategory: text("subcategory"), // 二级分类（辅料细类、豆子品牌）
  quantity: qty("quantity"),
  unit: text("unit"), // 奶按“箱”计用量
  isRefund: boolean("is_refund").notNull().default(false),
  unitPrice: money("unit_price"),
  amount: money("amount").notNull(),
  cost: money("cost"),
  grossProfit: money("gross_profit"),
  payMethod: text("pay_method"),
  excluded: boolean("excluded").notNull().default(false),
  excludeReason: text("exclude_reason"),
  sourceSystem: text("source_system").notNull().default("对账单"),
  sourceRef: text("source_ref"),
}, (t) => [
  index("ledger_line_batch_idx").on(t.batchId),
  index("ledger_line_customer_idx").on(t.customerId, t.date),
  check("ledger_line_excluded_ck", sql`excluded = (exclude_reason is not null)`),
]);

/** 每城最新一份账本的月末，“曾经合作”按它算 */
export const ledgerPeriod = pgTable("ledger_period", {
  cityId: ref("city_id").primaryKey().references(() => city.id),
  periodEnd: date("period_end").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/**
 * 某客户某月汇总：只算正向供货，退款售后单列。
 * 只有奶按箱计用量；咖啡、辅料单位不一（包、瓶、件），只记金额。
 */
export const customerMonth = pgTable("customer_month", {
  customerId: ref("customer_id").notNull().references(() => customer.id),
  month: text("month").notNull(),
  milkBox: qty("milk_box").notNull().default(0), milkAmt: money("milk_amt").notNull().default(0),
  coffeeAmt: money("coffee_amt").notNull().default(0),
  auxAmt: money("aux_amt").notNull().default(0),
  otherAmt: money("other_amt").notNull().default(0),
  refundAmt: money("refund_amt").notNull().default(0),
  orderDays: integer("order_days").notNull().default(0),
  lastOrderDate: date("last_order_date"),
}, (t) => [primaryKey({ columns: [t.customerId, t.month] }), check("customer_month_month_ck", monthCheck("month"))]);

/** 某月算出的一条信号；rule_versions 记下用的规则版本 */
export const signal = pgTable("signal", {
  id: id(),
  customerId: ref("customer_id").notNull().references(() => customer.id),
  month: text("month").notNull(),
  kind: text("kind").notNull(),
  value: jsonb("value"),
  reason: text("reason"),
  ruleVersions: jsonb("rule_versions").$type<Record<string, number>>(),
  createdAt: createdAt(),
}, (t) => [
  check("signal_kind_ck", oneOf("kind", SIGNAL_KIND)),
  index("signal_customer_idx").on(t.customerId, t.month),
]);

/** 一次签约（首单）与首单当天的负责人 */
export const signing = pgTable("signing", {
  id: id(),
  customerId: ref("customer_id").notNull().references(() => customer.id),
  storeId: ref("store_id").references(() => store.id),
  firstOrderDate: date("first_order_date").notNull(),
  ownerSpId: ref("owner_sp_id").references(() => salesperson.id),
  hadVisit: boolean("had_visit").notNull().default(false),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("signing_customer_uq").on(t.customerId)]);

/** 财务信息页的核实结果（选填，一个客户一条，改了就覆盖；改动进 audit_log） */
export const finNote = pgTable("fin_note", {
  customerId: ref("customer_id").primaryKey().references(() => customer.id),
  note: text("note").notNull(),
  updatedBy: ref("updated_by").references(() => appUser.id),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, () => [check("fin_note_ck", oneOf("note", FIN_NOTE))]);

/**
 * 客户合并：客户采购里把未归类的客户合并成一张或并入已归类的客户。
 * 账本行改挂到 into；别名不动（还挂在 from 上），拆开时按别名把账本行挂回去；再导入对账单时 from 的行照样挂到 into。
 */
export const customerMerge = pgTable("customer_merge", {
  id: id(),
  fromCustomerId: ref("from_customer_id").notNull().references(() => customer.id),
  intoCustomerId: ref("into_customer_id").notNull().references(() => customer.id),
  mergedBy: ref("merged_by").references(() => appUser.id),
  mergedAt: ts("merged_at").notNull().defaultNow(),
  undoneBy: ref("undone_by").references(() => appUser.id),
  undoneAt: ts("undone_at"),
}, (t) => [
  check("customer_merge_self_ck", sql`from_customer_id <> into_customer_id`),
  uniqueIndex("customer_merge_from_uq").on(t.fromCustomerId).where(sql`undone_at is null`),
  index("customer_merge_into_idx").on(t.intoCustomerId),
]);
