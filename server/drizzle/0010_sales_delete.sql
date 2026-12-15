ALTER TABLE "salesperson" DROP CONSTRAINT "salesperson_status_ck";--> statement-breakpoint
ALTER TABLE "salesperson" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "salesperson" ADD CONSTRAINT "salesperson_status_ck" CHECK (status in ('在职', '离职', '已删除'));