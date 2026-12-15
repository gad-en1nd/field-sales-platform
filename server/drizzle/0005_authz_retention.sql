CREATE TABLE "photo_upload" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment" text NOT NULL,
	"object_key" text NOT NULL,
	"city_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"role_id" bigint NOT NULL,
	"salesperson_id" bigint NOT NULL,
	"purpose" text NOT NULL,
	"store_id" bigint,
	"report_client_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	CONSTRAINT "photo_upload_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "photo_upload_status_ck" CHECK (status in ('pending', 'consumed')),
	CONSTRAINT "photo_upload_target_ck" CHECK ((purpose = 'checkin' and store_id is not null and report_client_id is null)
    or (purpose = 'store_report' and store_id is null and report_client_id is not null))
);
--> statement-breakpoint
ALTER TABLE "milk_brand" DROP CONSTRAINT "milk_brand_name_unique";--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_action_ck";--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "city_id" bigint;--> statement-breakpoint
ALTER TABLE "milk_brand" ADD COLUMN "city_id" bigint;--> statement-breakpoint
ALTER TABLE "store_report" ADD COLUMN "reporter_user_id" bigint;--> statement-breakpoint
ALTER TABLE "store_report" ADD COLUMN "reporter_role_id" bigint;--> statement-breakpoint
ALTER TABLE "photo_upload" ADD CONSTRAINT "photo_upload_city_id_city_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."city"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_upload" ADD CONSTRAINT "photo_upload_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_upload" ADD CONSTRAINT "photo_upload_role_id_user_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."user_role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_upload" ADD CONSTRAINT "photo_upload_salesperson_id_salesperson_id_fk" FOREIGN KEY ("salesperson_id") REFERENCES "public"."salesperson"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_upload" ADD CONSTRAINT "photo_upload_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "photo_upload_expiry_idx" ON "photo_upload" USING btree ("status","expires_at");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_city_id_city_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."city"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milk_brand" ADD CONSTRAINT "milk_brand_city_id_city_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."city"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_report" ADD CONSTRAINT "store_report_reporter_user_id_app_user_id_fk" FOREIGN KEY ("reporter_user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_report" ADD CONSTRAINT "store_report_reporter_role_id_user_role_id_fk" FOREIGN KEY ("reporter_role_id") REFERENCES "public"."user_role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_city_idx" ON "audit_log" USING btree ("city_id","id");--> statement-breakpoint
ALTER TABLE "milk_brand" ADD CONSTRAINT "milk_brand_city_name_uq" UNIQUE NULLS NOT DISTINCT("city_id","name");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_action_ck" CHECK (action in ('insert', 'update', 'delete', 'purge', 'read'));
--> statement-breakpoint
CREATE FUNCTION audit_target_city(p_table text, p_row text, p_at timestamptz) RETURNS bigint
LANGUAGE plpgsql STABLE AS $$
DECLARE
  k bigint;
  result bigint;
BEGIN
  IF split_part(p_row, ':', 1) !~ '^[0-9]{1,18}$' THEN RETURN NULL; END IF;
  k := split_part(p_row, ':', 1)::bigint;
  CASE p_table
    WHEN 'checkin' THEN SELECT s.city_id INTO result FROM checkin c JOIN store s ON s.id = c.store_id WHERE c.id = k;
    WHEN 'handover' THEN SELECT d.city_id INTO result FROM handover h JOIN district d ON d.id = h.district_id WHERE h.id = k;
    WHEN 'district_owner' THEN SELECT d.city_id INTO result FROM district_owner o JOIN district d ON d.id = o.district_id WHERE o.id = k;
    WHEN 'plan_item' THEN SELECT s.city_id INTO result FROM plan_item i JOIN store s ON s.id = i.store_id WHERE i.id = k;
    WHEN 'store_brand' THEN SELECT s.city_id INTO result FROM store_brand b JOIN store s ON s.id = b.store_id WHERE b.id = k;
    WHEN 'store_report' THEN SELECT s.city_id INTO result FROM store_report r JOIN store s ON s.id = r.store_id WHERE r.id = k;
    WHEN 'change' THEN SELECT m.city_id INTO result FROM change c JOIN month_update m ON m.id = c.month_update_id WHERE c.id = k;
    WHEN 'month_update' THEN SELECT city_id INTO result FROM month_update WHERE id = k;
    WHEN 'store', 'store_phone' THEN SELECT city_id INTO result FROM store WHERE id = k;
    WHEN 'brand_group' THEN SELECT city_id INTO result FROM brand_group WHERE id = k;
    WHEN 'milk_brand' THEN SELECT city_id INTO result FROM milk_brand WHERE id = k;
    WHEN 'fin_note' THEN SELECT city_id INTO result FROM customer WHERE id = k;
    WHEN 'user_role' THEN SELECT city_id INTO result FROM user_role WHERE id = k;
    WHEN 'salesperson', 'quota' THEN SELECT city_id INTO result FROM salesperson WHERE id = k;
    WHEN 'app_user', 'auth_password' THEN
      SELECT CASE WHEN count(DISTINCT city_id) = 1 AND count(*) = count(city_id) THEN min(city_id) END
      INTO result FROM user_role WHERE user_id = k AND valid_from <= p_at AND (valid_to IS NULL OR valid_to > p_at);
    ELSE RETURN NULL;
  END CASE;
  RETURN result;
END $$;
--> statement-breakpoint
ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_update;
--> statement-breakpoint
UPDATE audit_log SET city_id = audit_target_city(table_name, row_id, at),
    "before" = CASE WHEN table_name = 'checkin' THEN "before" - 'answers' ELSE "before" END,
    "after" = CASE WHEN table_name = 'checkin' THEN "after" - 'answers' ELSE "after" END;
--> statement-breakpoint
ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_update;
--> statement-breakpoint
INSERT INTO milk_brand(city_id, name, is_default, sort, deleted_at, created_at, created_by)
SELECT c.id, m.name, m.is_default, m.sort, m.deleted_at, m.created_at, m.created_by
FROM city c CROSS JOIN milk_brand m WHERE c.status IN ('试运行', '上线') AND m.city_id IS NULL;
--> statement-breakpoint
DELETE FROM milk_brand WHERE city_id IS NULL AND NOT is_default;
--> statement-breakpoint
UPDATE store_report r
SET reporter_user_id = s.created_by, reporter_role_id = (
  SELECT CASE WHEN count(*) = 1 THEN min(ur.id) END
  FROM user_role ur WHERE ur.user_id = s.created_by AND ur.salesperson_id = r.reporter_sp_id
    AND ur.city_id = s.city_id AND ur.role = 'sales'
    AND ur.valid_from <= r.reported_at AND (ur.valid_to IS NULL OR ur.valid_to > r.reported_at)
)
FROM store s WHERE r.store_id = s.id AND s.source = 'sales_report' AND r.client_id IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION redact_checkin_answers(v jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(v) <> 'object' THEN v ELSE v
    || CASE WHEN v ? 'contact_name' THEN '{"contact_name":"已清除"}'::jsonb ELSE '{}'::jsonb END
    || CASE WHEN v ? 'contact' THEN '{"contact":"已清除"}'::jsonb ELSE '{}'::jsonb END END
$$;
--> statement-breakpoint
CREATE FUNCTION checkin_edit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('fieldops.purge', true), '') = 'on'
     AND OLD.field = 'answers'
     AND (NEW.id, NEW.checkin_id, NEW.field, NEW.at, NEW.by_user_id)
         IS NOT DISTINCT FROM (OLD.id, OLD.checkin_id, OLD.field, OLD.at, OLD.by_user_id)
     AND NEW.old_value IS NOT DISTINCT FROM redact_checkin_answers(OLD.old_value)
     AND NEW.new_value IS NOT DISTINCT FROM redact_checkin_answers(OLD.new_value) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'checkin_edit 只追加，不能修改' USING ERRCODE = 'check_violation';
END $$;
--> statement-breakpoint
DROP TRIGGER checkin_edit_no_update ON checkin_edit;
--> statement-breakpoint
CREATE TRIGGER checkin_edit_no_update BEFORE UPDATE ON checkin_edit FOR EACH ROW EXECUTE FUNCTION checkin_edit_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION purge_checkin_contact(p_checkin_id bigint, p_note text) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  purged timestamptz;
  edited integer;
BEGIN
  SELECT contact_purged_at INTO purged FROM checkin WHERE id = p_checkin_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM set_config('fieldops.purge', 'on', true);
  IF purged IS NULL THEN
    UPDATE checkin SET answers = redact_checkin_answers(answers), contact_purged_at = now() WHERE id = p_checkin_id;
  END IF;
  UPDATE checkin_edit SET old_value = redact_checkin_answers(old_value), new_value = redact_checkin_answers(new_value)
    WHERE checkin_id = p_checkin_id AND field = 'answers' AND (
      old_value IS DISTINCT FROM redact_checkin_answers(old_value)
      OR new_value IS DISTINCT FROM redact_checkin_answers(new_value)
    );
  GET DIAGNOSTICS edited = ROW_COUNT;
  PERFORM set_config('fieldops.purge', 'off', true);
  IF purged IS NOT NULL AND edited = 0 THEN RETURN false; END IF;
  INSERT INTO audit_log (table_name, row_id, city_id, action, note)
    VALUES ('checkin', p_checkin_id::text, audit_target_city('checkin', p_checkin_id::text, now()), 'purge',
      regexp_replace(p_note, '(?<![0-9])1[0-9]{10}(?![0-9])', '****', 'g'));
  RETURN true;
END $$;
