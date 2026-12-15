ALTER TABLE "app_user" DROP CONSTRAINT "app_user_status_ck";--> statement-breakpoint
ALTER TABLE "app_user" DROP CONSTRAINT "app_user_phone_ck";--> statement-breakpoint
ALTER TABLE "app_user" ALTER COLUMN "phone" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app_user" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app_user" ADD CONSTRAINT "app_user_status_ck" CHECK (status in ('在职', '停用', '已删除'));--> statement-breakpoint
ALTER TABLE "app_user" ADD CONSTRAINT "app_user_phone_ck" CHECK ((status = '已删除' and phone is null) or phone ~ '^1[0-9]{10}$');