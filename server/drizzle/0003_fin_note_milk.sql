CREATE TABLE "fin_note" (
	"customer_id" bigint PRIMARY KEY NOT NULL,
	"note" text NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fin_note_ck" CHECK (note in ('确认停业', '换了供应商', '生意变差', '季节性', '在扩张 / 新开店', '其他'))
);
--> statement-breakpoint
ALTER TABLE "fin_note" ADD CONSTRAINT "fin_note_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin_note" ADD CONSTRAINT "fin_note_updated_by_app_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- 牛奶品牌预置 6 个：默认品牌不能删，运营可以加
INSERT INTO "milk_brand" ("name", "is_default", "sort") VALUES ('示例奶一', true, 1), ('示例奶二', true, 2), ('示例奶三', true, 3), ('示例奶四', true, 4), ('示例奶五', true, 5), ('示例奶六', true, 6) ON CONFLICT ("name") DO NOTHING;
