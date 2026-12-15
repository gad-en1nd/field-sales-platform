ALTER TABLE "auth_password" ALTER COLUMN "must_change" SET DEFAULT false;--> statement-breakpoint
-- 销售、运营首次登录不再强制改密码；已开号还没改的，一并放行
UPDATE "auth_password" SET "must_change" = false WHERE "must_change";
