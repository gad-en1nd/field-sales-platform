ALTER TABLE "plan_item" ADD COLUMN "sales_edit" text;--> statement-breakpoint
ALTER TABLE "plan_item" ADD CONSTRAINT "plan_item_sales_edit_ck" CHECK (sales_edit is null or sales_edit in ('添加', '挪动'));