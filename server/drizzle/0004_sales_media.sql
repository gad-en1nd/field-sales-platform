ALTER TABLE "checkin" ADD COLUMN "clock_skew_ms" integer;--> statement-breakpoint
ALTER TABLE "photo" ADD COLUMN "taken_at_known" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "photo" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "photo" ADD CONSTRAINT "photo_source_ck" CHECK (source is null or source in ('live', 'picker'));