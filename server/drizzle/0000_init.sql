CREATE TABLE "app_user" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "app_user_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"status" text DEFAULT '在职' NOT NULL,
	"disabled_at" timestamp with time zone,
	"is_test" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "app_user_code_unique" UNIQUE("code"),
	CONSTRAINT "app_user_phone_unique" UNIQUE("phone"),
	CONSTRAINT "app_user_status_ck" CHECK (status in ('在职', '停用')),
	CONSTRAINT "app_user_phone_ck" CHECK (phone ~ '^1[0-9]{10}$')
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_user_id" bigint,
	"actor_role_id" bigint,
	"table_name" text NOT NULL,
	"row_id" text NOT NULL,
	"action" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"note" text,
	CONSTRAINT "audit_action_ck" CHECK (action in ('insert', 'update', 'delete', 'purge'))
);
--> statement-breakpoint
CREATE TABLE "auth_password" (
	"user_id" bigint PRIMARY KEY NOT NULL,
	"password_hash" text NOT NULL,
	"must_change" boolean DEFAULT true NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"set_by" bigint,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_session" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "auth_session_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint NOT NULL,
	"token_hash" text NOT NULL,
	"active_role_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"user_agent" text,
	CONSTRAINT "auth_session_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "city" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "city_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"name" text NOT NULL,
	"adcode" text NOT NULL,
	"status" text DEFAULT '未上线' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "city_code_unique" UNIQUE("code"),
	CONSTRAINT "city_adcode_unique" UNIQUE("adcode"),
	CONSTRAINT "city_status_ck" CHECK (status in ('未上线', '试运行', '上线'))
);
--> statement-breakpoint
CREATE TABLE "district" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "district_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"city_id" bigint NOT NULL,
	"name" text NOT NULL,
	"adcode" text NOT NULL,
	"center" jsonb,
	"area_km2" integer,
	"boundary" jsonb NOT NULL,
	"boundary_month" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "district_code_unique" UNIQUE("code"),
	CONSTRAINT "district_adcode_unique" UNIQUE("adcode")
);
--> statement-breakpoint
CREATE TABLE "district_owner" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "district_owner_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"district_id" bigint NOT NULL,
	"salesperson_id" bigint NOT NULL,
	"valid_from" timestamp with time zone NOT NULL,
	"valid_to" timestamp with time zone,
	"handover_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "district_owner_range_ck" CHECK (valid_to is null or valid_to > valid_from)
);
--> statement-breakpoint
CREATE TABLE "handover" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "handover_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"district_id" bigint NOT NULL,
	"from_sp_id" bigint,
	"to_sp_id" bigint NOT NULL,
	"mode" text NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT '待生效' NOT NULL,
	"moved_cards" integer DEFAULT 0 NOT NULL,
	"note" text,
	"operator_id" bigint,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "handover_code_unique" UNIQUE("code"),
	CONSTRAINT "handover_mode_ck" CHECK (mode in ('下周一', '立即')),
	CONSTRAINT "handover_status_ck" CHECK (status in ('待生效', '已生效', '已撤销'))
);
--> statement-breakpoint
CREATE TABLE "quota" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "quota_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"salesperson_id" bigint NOT NULL,
	"week_monday" date NOT NULL,
	"d1" smallint NOT NULL,
	"d2" smallint NOT NULL,
	"d3" smallint NOT NULL,
	"d4" smallint NOT NULL,
	"d5" smallint NOT NULL,
	"d6" smallint NOT NULL,
	"d7" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "quota_monday_ck" CHECK (extract(isodow from week_monday) = 1)
);
--> statement-breakpoint
CREATE TABLE "salesperson" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "salesperson_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"city_id" bigint NOT NULL,
	"name" text NOT NULL,
	"color" text,
	"avatar_char" text,
	"status" text DEFAULT '在职' NOT NULL,
	"left_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "salesperson_code_unique" UNIQUE("code"),
	CONSTRAINT "salesperson_status_ck" CHECK (status in ('在职', '离职'))
);
--> statement-breakpoint
CREATE TABLE "setting" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "setting_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"key" text NOT NULL,
	"version" integer NOT NULL,
	"value" jsonb NOT NULL,
	"note" text,
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	"set_by" bigint
);
--> statement-breakpoint
CREATE TABLE "user_role" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "user_role_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint NOT NULL,
	"role" text NOT NULL,
	"city_id" bigint,
	"salesperson_id" bigint,
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_to" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "user_role_role_ck" CHECK (role in ('sales', 'city_ops', 'hq_admin')),
	CONSTRAINT "user_role_shape_ck" CHECK (
    (role = 'hq_admin' and city_id is null and salesperson_id is null)
    or (role = 'city_ops' and city_id is not null and salesperson_id is null)
    or (role = 'sales' and city_id is not null and salesperson_id is not null))
);
--> statement-breakpoint
CREATE TABLE "brand_group" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "brand_group_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"city_id" bigint NOT NULL,
	"name" text NOT NULL,
	"name_source" text DEFAULT 'auto' NOT NULL,
	"brand_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "brand_group_src_ck" CHECK (name_source in ('auto', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "milk_brand" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "milk_brand_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "milk_brand_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "store" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "store_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"city_id" bigint NOT NULL,
	"district_id" bigint,
	"name" text NOT NULL,
	"brand_key" text,
	"biz_type" text,
	"address" text DEFAULT '' NOT NULL,
	"lng" numeric(10, 6) NOT NULL,
	"lat" numeric(10, 6) NOT NULL,
	"source" text NOT NULL,
	"status" text DEFAULT '在营' NOT NULL,
	"offline_reason" text,
	"offline_at" timestamp with time zone,
	"first_seen_month" text NOT NULL,
	"last_seen_month" text NOT NULL,
	"scale" text DEFAULT '单店' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "store_code_unique" UNIQUE("code"),
	CONSTRAINT "store_biz_ck" CHECK (biz_type is null or biz_type in ('coffee', 'tea', 'bakery')),
	CONSTRAINT "store_source_ck" CHECK (source in ('amap', 'sales_report')),
	CONSTRAINT "store_status_ck" CHECK (status in ('在营', '疑似关店', '下线', '待审核', '驳回')),
	CONSTRAINT "store_offline_ck" CHECK (offline_reason is null or offline_reason in ('连续搜不到', '销售报关店')),
	CONSTRAINT "store_scale_ck" CHECK (scale in ('单店', '本地多店', '中央厨房', '全国连锁')),
	CONSTRAINT "store_first_month_ck" CHECK (first_seen_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "store_last_month_ck" CHECK (last_seen_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
CREATE TABLE "store_brand" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "store_brand_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"store_id" bigint NOT NULL,
	"brand_group_id" bigint NOT NULL,
	"source" text DEFAULT 'auto' NOT NULL,
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_to" timestamp with time zone,
	"created_by" bigint,
	CONSTRAINT "store_brand_src_ck" CHECK (source in ('auto', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "store_month" (
	"store_id" bigint NOT NULL,
	"month" text NOT NULL,
	"name" text NOT NULL,
	"tel" text,
	"hours" text,
	"typecode" text,
	"rating" real,
	"cost" integer,
	"photo_count" integer DEFAULT 0 NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"collected_on" date NOT NULL,
	CONSTRAINT "store_month_store_id_month_pk" PRIMARY KEY("store_id","month"),
	CONSTRAINT "store_month_month_ck" CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
CREATE TABLE "store_poi" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "store_poi_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"store_id" bigint NOT NULL,
	"poi_id" text NOT NULL,
	"valid_from" date NOT NULL,
	"valid_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "store_profile" (
	"store_id" bigint PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "store_report" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "store_report_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"store_id" bigint NOT NULL,
	"reporter_sp_id" bigint NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"client_id" text,
	"reviewer_id" bigint,
	"result" text,
	"reviewed_at" timestamp with time zone,
	"note" text,
	CONSTRAINT "store_report_code_unique" UNIQUE("code"),
	CONSTRAINT "store_report_client_id_unique" UNIQUE("client_id"),
	CONSTRAINT "store_report_result_ck" CHECK (result is null or result in ('通过', '驳回'))
);
--> statement-breakpoint
CREATE TABLE "store_tag" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "store_tag_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"store_id" bigint NOT NULL,
	"tag_key" text NOT NULL,
	"value" jsonb NOT NULL,
	"source" text DEFAULT 'sales_visit' NOT NULL,
	"source_checkin_id" bigint,
	"as_of" timestamp with time zone NOT NULL,
	CONSTRAINT "store_tag_key_ck" CHECK (tag_key in ('need', 'intent', 'channel')),
	CONSTRAINT "store_tag_src_ck" CHECK (source = 'sales_visit')
);
--> statement-breakpoint
CREATE TABLE "store_tag_month" (
	"store_id" bigint NOT NULL,
	"month" text NOT NULL,
	"tag_key" text NOT NULL,
	"value" jsonb NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "store_tag_month_store_id_month_tag_key_pk" PRIMARY KEY("store_id","month","tag_key"),
	CONSTRAINT "store_tag_month_src_ck" CHECK (source in ('ledger', 'amap')),
	CONSTRAINT "store_tag_month_month_ck" CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
CREATE TABLE "customer" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "customer_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"city_id" bigint NOT NULL,
	"ship_city" text NOT NULL,
	"ship_district" text,
	"canonical_name" text NOT NULL,
	"kind" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_code_unique" UNIQUE("code"),
	CONSTRAINT "customer_kind_ck" CHECK (kind in ('终端', '终端·连锁账户', '二批', '内部往来'))
);
--> statement-breakpoint
CREATE TABLE "customer_alias" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "customer_alias_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"customer_id" bigint NOT NULL,
	"ledger_account" text NOT NULL,
	"raw_name" text NOT NULL,
	"first_month" text NOT NULL,
	CONSTRAINT "customer_alias_month_ck" CHECK (first_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
CREATE TABLE "customer_month" (
	"customer_id" bigint NOT NULL,
	"month" text NOT NULL,
	"milk_box" numeric(12, 3) DEFAULT 0 NOT NULL,
	"milk_amt" numeric(14, 2) DEFAULT 0 NOT NULL,
	"coffee_amt" numeric(14, 2) DEFAULT 0 NOT NULL,
	"aux_amt" numeric(14, 2) DEFAULT 0 NOT NULL,
	"other_amt" numeric(14, 2) DEFAULT 0 NOT NULL,
	"refund_amt" numeric(14, 2) DEFAULT 0 NOT NULL,
	"order_days" integer DEFAULT 0 NOT NULL,
	"last_order_date" date,
	CONSTRAINT "customer_month_customer_id_month_pk" PRIMARY KEY("customer_id","month"),
	CONSTRAINT "customer_month_month_ck" CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
CREATE TABLE "customer_poi_pending" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "customer_poi_pending_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"customer_id" bigint NOT NULL,
	"poi_id" text NOT NULL,
	"poi" jsonb NOT NULL,
	"match_tier" text,
	"judged_by" text NOT NULL,
	"judged_at" timestamp with time zone NOT NULL,
	"linked_at" timestamp with time zone,
	CONSTRAINT "customer_poi_pending_tier_ck" CHECK (match_tier is null or match_tier in ('高', '中', '低', '无候选')),
	CONSTRAINT "customer_poi_pending_by_ck" CHECK (judged_by in ('人工', '高档自动', '抽查'))
);
--> statement-breakpoint
CREATE TABLE "customer_store" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "customer_store_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"customer_id" bigint NOT NULL,
	"store_id" bigint,
	"verdict" text NOT NULL,
	"match_tier" text,
	"judged_by" text NOT NULL,
	"judged_user_id" bigint,
	"judged_at" timestamp with time zone NOT NULL,
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_to" timestamp with time zone,
	CONSTRAINT "customer_store_verdict_ck" CHECK (verdict in ('已匹配', '放点', '个人', '找不到')),
	CONSTRAINT "customer_store_tier_ck" CHECK (match_tier is null or match_tier in ('高', '中', '低', '无候选')),
	CONSTRAINT "customer_store_by_ck" CHECK (judged_by in ('人工', '高档自动', '抽查')),
	CONSTRAINT "customer_store_shape_ck" CHECK ((verdict in ('已匹配', '放点')) = (store_id is not null))
);
--> statement-breakpoint
CREATE TABLE "import_batch" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "import_batch_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"month" text NOT NULL,
	"ledger_account" text NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"rows" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT '导入中' NOT NULL,
	"replaced_batch_id" bigint,
	"source_system" text DEFAULT '对账单' NOT NULL,
	"imported_by" bigint,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_batch_status_ck" CHECK (status in ('导入中', '完成', '已被替换', '失败')),
	CONSTRAINT "import_batch_month_ck" CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
CREATE TABLE "ledger_line" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ledger_line_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"batch_id" bigint NOT NULL,
	"customer_id" bigint,
	"ledger_account" text NOT NULL,
	"raw_customer_name" text NOT NULL,
	"ship_city" text,
	"date" date NOT NULL,
	"product_id" bigint,
	"product_name" text NOT NULL,
	"category" text NOT NULL,
	"subcategory" text,
	"quantity" numeric(12, 3),
	"unit" text,
	"is_refund" boolean DEFAULT false NOT NULL,
	"unit_price" numeric(14, 2),
	"amount" numeric(14, 2) NOT NULL,
	"cost" numeric(14, 2),
	"gross_profit" numeric(14, 2),
	"pay_method" text,
	"excluded" boolean DEFAULT false NOT NULL,
	"exclude_reason" text,
	"source_system" text DEFAULT '对账单' NOT NULL,
	"source_ref" text,
	CONSTRAINT "ledger_line_excluded_ck" CHECK (excluded = (exclude_reason is not null))
);
--> statement-breakpoint
CREATE TABLE "ledger_period" (
	"city_id" bigint PRIMARY KEY NOT NULL,
	"period_end" date NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "product_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"category" text NOT NULL,
	CONSTRAINT "product_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "signal" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "signal_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"customer_id" bigint NOT NULL,
	"month" text NOT NULL,
	"kind" text NOT NULL,
	"value" jsonb,
	"reason" text,
	"rule_versions" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signal_kind_ck" CHECK (kind in ('断档', '用量下滑', '增强', '恢复订货', '签约', '流失线索'))
);
--> statement-breakpoint
CREATE TABLE "signing" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "signing_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"customer_id" bigint NOT NULL,
	"store_id" bigint,
	"first_order_date" date NOT NULL,
	"owner_sp_id" bigint,
	"had_visit" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "change" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "change_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"month_update_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"store_id" bigint,
	"customer_id" bigint,
	"before" jsonb,
	"after" jsonb,
	"confirm_status" text DEFAULT '无需' NOT NULL,
	"confirmed_by" bigint,
	"confirmed_at" timestamp with time zone,
	CONSTRAINT "change_kind_ck" CHECK (kind in ('新店', '信息变化', '换招牌', '疑似关店', '下线', '重新出现', '疑似换ID', '暂停营业', '新客户', '账本信号')),
	CONSTRAINT "change_confirm_ck" CHECK (confirm_status in ('无需', '待确认', '已确认', '已驳回'))
);
--> statement-breakpoint
CREATE TABLE "checkin" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "checkin_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"client_id" uuid NOT NULL,
	"store_id" bigint NOT NULL,
	"salesperson_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"device_time" timestamp with time zone NOT NULL,
	"server_time" timestamp with time zone DEFAULT now() NOT NULL,
	"lng" numeric(10, 6),
	"lat" numeric(10, 6),
	"raw_lng" numeric(10, 6),
	"raw_lat" numeric(10, 6),
	"raw_crs" text,
	"accuracy_m" real,
	"distance_m" real,
	"in_plan" boolean DEFAULT false NOT NULL,
	"plan_item_id" bigint,
	"review_flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"review_status" text DEFAULT '无需' NOT NULL,
	"reviewer_id" bigint,
	"reviewed_at" timestamp with time zone,
	"reject_reason" text,
	"reject_revoked" boolean DEFAULT false NOT NULL,
	"result" text,
	"gap_reason" text,
	"promised_date" date,
	"note" text,
	"form_template_id" bigint,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"merged_into_id" bigint,
	"contact_purged_at" timestamp with time zone,
	CONSTRAINT "checkin_code_unique" UNIQUE("code"),
	CONSTRAINT "checkin_client_id_unique" UNIQUE("client_id"),
	CONSTRAINT "checkin_review_ck" CHECK (review_status in ('无需', '待复核', '通过', '驳回', '超时自动通过')),
	CONSTRAINT "checkin_flags_ck" CHECK (review_flags <@ array['距离异常', '定位不准', '无定位', '行程异常', '照片时间不符', '补传过晚']::text[])
);
--> statement-breakpoint
CREATE TABLE "checkin_edit" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "checkin_edit_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"checkin_id" bigint NOT NULL,
	"field" text NOT NULL,
	"old_value" jsonb,
	"new_value" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"by_user_id" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cooldown" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cooldown_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"store_id" bigint NOT NULL,
	"until" date NOT NULL,
	"reason" text NOT NULL,
	"source_checkin_id" bigint,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cooldown_reason_ck" CHECK (reason in ('拜访结果', '拒绝', '连续没见到'))
);
--> statement-breakpoint
CREATE TABLE "day_log" (
	"salesperson_id" bigint NOT NULL,
	"date" date NOT NULL,
	"stats" jsonb,
	"note" text,
	"frozen_at" timestamp with time zone,
	CONSTRAINT "day_log_salesperson_id_date_pk" PRIMARY KEY("salesperson_id","date")
);
--> statement-breakpoint
CREATE TABLE "form_template" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "form_template_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"version" integer NOT NULL,
	"fields" jsonb NOT NULL,
	"enabled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "form_template_version_unique" UNIQUE("version")
);
--> statement-breakpoint
CREATE TABLE "month_update" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "month_update_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"city_id" bigint NOT NULL,
	"month" text NOT NULL,
	"steps" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"amap_calls" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "month_update_month_ck" CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
CREATE TABLE "photo" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "photo_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"checkin_id" bigint,
	"store_report_id" bigint,
	"object_key" text NOT NULL,
	"taken_at" timestamp with time zone NOT NULL,
	"size_bytes" integer,
	"expires_on" date NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photo_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "photo_owner_ck" CHECK (num_nonnulls(checkin_id, store_report_id) = 1)
);
--> statement-breakpoint
CREATE TABLE "plan" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "plan_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"salesperson_id" bigint NOT NULL,
	"week_monday" date NOT NULL,
	"status" text DEFAULT '草稿' NOT NULL,
	"published_at" timestamp with time zone,
	"route_sorted" boolean DEFAULT false NOT NULL,
	"rule_versions" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "plan_status_ck" CHECK (status in ('草稿', '已发布')),
	CONSTRAINT "plan_monday_ck" CHECK (extract(isodow from week_monday) = 1)
);
--> statement-breakpoint
CREATE TABLE "plan_item" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "plan_item_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"plan_id" bigint NOT NULL,
	"store_id" bigint NOT NULL,
	"lane" text NOT NULL,
	"reason" text,
	"weekday" smallint,
	"seq" integer,
	"source" text DEFAULT '系统' NOT NULL,
	"handover_id" bigint,
	"from_sp_id" bigint,
	"carried_from_item_id" bigint,
	"status" text DEFAULT '待拜访' NOT NULL,
	"invalid_reason" text,
	"settle_result" text,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "plan_item_source_ck" CHECK (source in ('系统', '手动', '交接')),
	CONSTRAINT "plan_item_status_ck" CHECK (status in ('待拜访', '已打卡', '已打卡·待复核', '跳过', '失效', '未完成')),
	CONSTRAINT "plan_item_settle_ck" CHECK (settle_result is null or settle_result in ('进下周', '回候选池')),
	CONSTRAINT "plan_item_weekday_ck" CHECK (weekday is null or weekday between 1 and 7)
);
--> statement-breakpoint
CREATE TABLE "recording" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "recording_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" uuid NOT NULL,
	"store_id" bigint NOT NULL,
	"salesperson_id" bigint NOT NULL,
	"checkin_id" bigint,
	"visit_date" date NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"duration_s" integer,
	"size_bytes" integer,
	"format" text,
	"status" text DEFAULT '录制中' NOT NULL,
	"interrupted" boolean DEFAULT false NOT NULL,
	"seg_count" integer DEFAULT 0 NOT NULL,
	"object_key" text,
	"transcript" text,
	"expires_on" date NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recording_client_id_unique" UNIQUE("client_id"),
	CONSTRAINT "recording_status_ck" CHECK (status in ('录制中', '待上传', '已上传', '转写中', '已转写', '失败'))
);
--> statement-breakpoint
CREATE TABLE "skip" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "skip_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"store_id" bigint NOT NULL,
	"week_monday" date NOT NULL,
	"plan_item_id" bigint,
	"operator_id" bigint,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "week_report" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "week_report_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"scope" text NOT NULL,
	"city_id" bigint NOT NULL,
	"salesperson_id" bigint,
	"week_monday" date NOT NULL,
	"content" jsonb NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "week_report_uq" UNIQUE NULLS NOT DISTINCT("city_id","week_monday","scope","salesperson_id"),
	CONSTRAINT "week_report_scope_ck" CHECK (scope in ('个人', '全员')),
	CONSTRAINT "week_report_shape_ck" CHECK ((scope = '个人') = (salesperson_id is not null))
);
--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_user_id_app_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_role_id_user_role_id_fk" FOREIGN KEY ("actor_role_id") REFERENCES "public"."user_role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_password" ADD CONSTRAINT "auth_password_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_password" ADD CONSTRAINT "auth_password_set_by_app_user_id_fk" FOREIGN KEY ("set_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_session" ADD CONSTRAINT "auth_session_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_session" ADD CONSTRAINT "auth_session_active_role_id_user_role_id_fk" FOREIGN KEY ("active_role_id") REFERENCES "public"."user_role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "district" ADD CONSTRAINT "district_city_id_city_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."city"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "district_owner" ADD CONSTRAINT "district_owner_district_id_district_id_fk" FOREIGN KEY ("district_id") REFERENCES "public"."district"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "district_owner" ADD CONSTRAINT "district_owner_salesperson_id_salesperson_id_fk" FOREIGN KEY ("salesperson_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handover" ADD CONSTRAINT "handover_district_id_district_id_fk" FOREIGN KEY ("district_id") REFERENCES "public"."district"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handover" ADD CONSTRAINT "handover_from_sp_id_salesperson_id_fk" FOREIGN KEY ("from_sp_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handover" ADD CONSTRAINT "handover_to_sp_id_salesperson_id_fk" FOREIGN KEY ("to_sp_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handover" ADD CONSTRAINT "handover_operator_id_app_user_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handover" ADD CONSTRAINT "handover_cancelled_by_app_user_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quota" ADD CONSTRAINT "quota_salesperson_id_salesperson_id_fk" FOREIGN KEY ("salesperson_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salesperson" ADD CONSTRAINT "salesperson_city_id_city_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."city"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "setting" ADD CONSTRAINT "setting_set_by_app_user_id_fk" FOREIGN KEY ("set_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_role" ADD CONSTRAINT "user_role_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_role" ADD CONSTRAINT "user_role_city_id_city_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."city"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_role" ADD CONSTRAINT "user_role_salesperson_id_salesperson_id_fk" FOREIGN KEY ("salesperson_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_group" ADD CONSTRAINT "brand_group_city_id_city_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."city"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store" ADD CONSTRAINT "store_city_id_city_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."city"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store" ADD CONSTRAINT "store_district_id_district_id_fk" FOREIGN KEY ("district_id") REFERENCES "public"."district"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_brand" ADD CONSTRAINT "store_brand_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_brand" ADD CONSTRAINT "store_brand_brand_group_id_brand_group_id_fk" FOREIGN KEY ("brand_group_id") REFERENCES "public"."brand_group"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_month" ADD CONSTRAINT "store_month_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_poi" ADD CONSTRAINT "store_poi_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_profile" ADD CONSTRAINT "store_profile_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_report" ADD CONSTRAINT "store_report_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_report" ADD CONSTRAINT "store_report_reporter_sp_id_salesperson_id_fk" FOREIGN KEY ("reporter_sp_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_report" ADD CONSTRAINT "store_report_reviewer_id_app_user_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_tag" ADD CONSTRAINT "store_tag_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_tag_month" ADD CONSTRAINT "store_tag_month_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_city_id_city_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."city"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_alias" ADD CONSTRAINT "customer_alias_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_month" ADD CONSTRAINT "customer_month_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_poi_pending" ADD CONSTRAINT "customer_poi_pending_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_store" ADD CONSTRAINT "customer_store_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_store" ADD CONSTRAINT "customer_store_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_store" ADD CONSTRAINT "customer_store_judged_user_id_app_user_id_fk" FOREIGN KEY ("judged_user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batch" ADD CONSTRAINT "import_batch_imported_by_app_user_id_fk" FOREIGN KEY ("imported_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_line" ADD CONSTRAINT "ledger_line_batch_id_import_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batch"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_line" ADD CONSTRAINT "ledger_line_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_line" ADD CONSTRAINT "ledger_line_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_period" ADD CONSTRAINT "ledger_period_city_id_city_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."city"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signal" ADD CONSTRAINT "signal_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing" ADD CONSTRAINT "signing_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing" ADD CONSTRAINT "signing_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing" ADD CONSTRAINT "signing_owner_sp_id_salesperson_id_fk" FOREIGN KEY ("owner_sp_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change" ADD CONSTRAINT "change_month_update_id_month_update_id_fk" FOREIGN KEY ("month_update_id") REFERENCES "public"."month_update"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change" ADD CONSTRAINT "change_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change" ADD CONSTRAINT "change_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change" ADD CONSTRAINT "change_confirmed_by_app_user_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin" ADD CONSTRAINT "checkin_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin" ADD CONSTRAINT "checkin_salesperson_id_salesperson_id_fk" FOREIGN KEY ("salesperson_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin" ADD CONSTRAINT "checkin_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin" ADD CONSTRAINT "checkin_plan_item_id_plan_item_id_fk" FOREIGN KEY ("plan_item_id") REFERENCES "public"."plan_item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin" ADD CONSTRAINT "checkin_reviewer_id_app_user_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin" ADD CONSTRAINT "checkin_form_template_id_form_template_id_fk" FOREIGN KEY ("form_template_id") REFERENCES "public"."form_template"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin_edit" ADD CONSTRAINT "checkin_edit_checkin_id_checkin_id_fk" FOREIGN KEY ("checkin_id") REFERENCES "public"."checkin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin_edit" ADD CONSTRAINT "checkin_edit_by_user_id_app_user_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cooldown" ADD CONSTRAINT "cooldown_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cooldown" ADD CONSTRAINT "cooldown_source_checkin_id_checkin_id_fk" FOREIGN KEY ("source_checkin_id") REFERENCES "public"."checkin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_log" ADD CONSTRAINT "day_log_salesperson_id_salesperson_id_fk" FOREIGN KEY ("salesperson_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "month_update" ADD CONSTRAINT "month_update_city_id_city_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."city"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo" ADD CONSTRAINT "photo_checkin_id_checkin_id_fk" FOREIGN KEY ("checkin_id") REFERENCES "public"."checkin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo" ADD CONSTRAINT "photo_store_report_id_store_report_id_fk" FOREIGN KEY ("store_report_id") REFERENCES "public"."store_report"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan" ADD CONSTRAINT "plan_salesperson_id_salesperson_id_fk" FOREIGN KEY ("salesperson_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_item" ADD CONSTRAINT "plan_item_plan_id_plan_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_item" ADD CONSTRAINT "plan_item_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_item" ADD CONSTRAINT "plan_item_handover_id_handover_id_fk" FOREIGN KEY ("handover_id") REFERENCES "public"."handover"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_item" ADD CONSTRAINT "plan_item_from_sp_id_salesperson_id_fk" FOREIGN KEY ("from_sp_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recording" ADD CONSTRAINT "recording_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recording" ADD CONSTRAINT "recording_salesperson_id_salesperson_id_fk" FOREIGN KEY ("salesperson_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recording" ADD CONSTRAINT "recording_checkin_id_checkin_id_fk" FOREIGN KEY ("checkin_id") REFERENCES "public"."checkin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skip" ADD CONSTRAINT "skip_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skip" ADD CONSTRAINT "skip_plan_item_id_plan_item_id_fk" FOREIGN KEY ("plan_item_id") REFERENCES "public"."plan_item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skip" ADD CONSTRAINT "skip_operator_id_app_user_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "week_report" ADD CONSTRAINT "week_report_city_id_city_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."city"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "week_report" ADD CONSTRAINT "week_report_salesperson_id_salesperson_id_fk" FOREIGN KEY ("salesperson_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_row_idx" ON "audit_log" USING btree ("table_name","row_id");--> statement-breakpoint
CREATE INDEX "auth_session_user_idx" ON "auth_session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "district_city_idx" ON "district" USING btree ("city_id");--> statement-breakpoint
CREATE INDEX "district_owner_sp_idx" ON "district_owner" USING btree ("salesperson_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quota_sp_week_uq" ON "quota" USING btree ("salesperson_id","week_monday");--> statement-breakpoint
CREATE UNIQUE INDEX "setting_key_version_uq" ON "setting" USING btree ("key","version");--> statement-breakpoint
CREATE UNIQUE INDEX "user_role_sales_open_uq" ON "user_role" USING btree ("salesperson_id") WHERE valid_to is null and salesperson_id is not null;--> statement-breakpoint
CREATE INDEX "user_role_user_idx" ON "user_role" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "store_city_idx" ON "store" USING btree ("city_id");--> statement-breakpoint
CREATE INDEX "store_district_idx" ON "store" USING btree ("district_id");--> statement-breakpoint
CREATE UNIQUE INDEX "store_brand_open_uq" ON "store_brand" USING btree ("store_id") WHERE valid_to is null;--> statement-breakpoint
CREATE INDEX "store_brand_group_idx" ON "store_brand" USING btree ("brand_group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "store_poi_open_poi_uq" ON "store_poi" USING btree ("poi_id") WHERE valid_to is null;--> statement-breakpoint
CREATE UNIQUE INDEX "store_poi_open_store_uq" ON "store_poi" USING btree ("store_id") WHERE valid_to is null;--> statement-breakpoint
CREATE INDEX "store_tag_store_idx" ON "store_tag" USING btree ("store_id","tag_key","as_of");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_ship_name_uq" ON "customer" USING btree ("ship_city","canonical_name");--> statement-breakpoint
CREATE INDEX "customer_city_idx" ON "customer" USING btree ("city_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_alias_uq" ON "customer_alias" USING btree ("ledger_account","raw_name");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_poi_pending_uq" ON "customer_poi_pending" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "customer_store_customer_idx" ON "customer_store" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "customer_store_store_idx" ON "customer_store" USING btree ("store_id");--> statement-breakpoint
CREATE UNIQUE INDEX "import_batch_current_uq" ON "import_batch" USING btree ("month","ledger_account") WHERE status = '完成';--> statement-breakpoint
CREATE INDEX "ledger_line_batch_idx" ON "ledger_line" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "ledger_line_customer_idx" ON "ledger_line" USING btree ("customer_id","date");--> statement-breakpoint
CREATE INDEX "signal_customer_idx" ON "signal" USING btree ("customer_id","month");--> statement-breakpoint
CREATE UNIQUE INDEX "signing_customer_uq" ON "signing" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "change_mu_idx" ON "change" USING btree ("month_update_id");--> statement-breakpoint
CREATE INDEX "checkin_store_idx" ON "checkin" USING btree ("store_id","server_time");--> statement-breakpoint
CREATE INDEX "checkin_sp_idx" ON "checkin" USING btree ("salesperson_id","server_time");--> statement-breakpoint
CREATE INDEX "checkin_review_idx" ON "checkin" USING btree ("review_status");--> statement-breakpoint
CREATE INDEX "checkin_edit_checkin_idx" ON "checkin_edit" USING btree ("checkin_id");--> statement-breakpoint
CREATE INDEX "cooldown_store_idx" ON "cooldown" USING btree ("store_id");--> statement-breakpoint
CREATE UNIQUE INDEX "month_update_uq" ON "month_update" USING btree ("city_id","month");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_sp_week_uq" ON "plan" USING btree ("salesperson_id","week_monday");--> statement-breakpoint
CREATE INDEX "plan_item_plan_idx" ON "plan_item" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "plan_item_store_idx" ON "plan_item" USING btree ("store_id");--> statement-breakpoint
CREATE INDEX "recording_store_idx" ON "recording" USING btree ("store_id");--> statement-breakpoint
CREATE INDEX "recording_sp_idx" ON "recording" USING btree ("salesperson_id");