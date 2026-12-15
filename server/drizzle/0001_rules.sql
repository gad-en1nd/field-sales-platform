-- 手写规则：Drizzle 描述不了的约束和触发器。只用 PG 16 自带功能，不装扩展。

-- 1. 同一区县的负责时间段不能重叠（整区分配）。
--    区县 id 包成单点区间，用 PG 自带的 range 索引做“相等 + 重叠”排除，不需要 btree_gist。
ALTER TABLE district_owner ADD CONSTRAINT district_owner_no_overlap
  EXCLUDE USING gist (
    int8range(district_id, district_id, '[]') WITH =,
    tstzrange(valid_from, coalesce(valid_to, 'infinity'::timestamptz), '[)') WITH &&
  );
--> statement-breakpoint

-- 2. 只追加：这些表不能删行。
CREATE FUNCTION forbid_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% 只追加，不能删除', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END $$;
--> statement-breakpoint
CREATE FUNCTION forbid_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% 只追加，不能修改', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER checkin_no_delete BEFORE DELETE ON checkin FOR EACH ROW EXECUTE FUNCTION forbid_delete();
--> statement-breakpoint
CREATE TRIGGER checkin_edit_no_delete BEFORE DELETE ON checkin_edit FOR EACH ROW EXECUTE FUNCTION forbid_delete();
--> statement-breakpoint
CREATE TRIGGER checkin_edit_no_update BEFORE UPDATE ON checkin_edit FOR EACH ROW EXECUTE FUNCTION forbid_update();
--> statement-breakpoint
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_delete();
--> statement-breakpoint
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_update();
--> statement-breakpoint
-- 照片、录音到期只删文件、留记录：行不能删，只能填 deleted_at
CREATE TRIGGER photo_no_delete BEFORE DELETE ON photo FOR EACH ROW EXECUTE FUNCTION forbid_delete();
--> statement-breakpoint
CREATE TRIGGER recording_no_delete BEFORE DELETE ON recording FOR EACH ROW EXECUTE FUNCTION forbid_delete();
--> statement-breakpoint
CREATE TRIGGER handover_no_delete BEFORE DELETE ON handover FOR EACH ROW EXECUTE FUNCTION forbid_delete();
--> statement-breakpoint
CREATE TRIGGER store_report_no_delete BEFORE DELETE ON store_report FOR EACH ROW EXECUTE FUNCTION forbid_delete();
--> statement-breakpoint
-- 导入批次留记录：账本行可以随重导覆盖，批次不能删
CREATE TRIGGER import_batch_no_delete BEFORE DELETE ON import_batch FOR EACH ROW EXECUTE FUNCTION forbid_delete();
--> statement-breakpoint

-- 3. 打卡：手机时间、服务器时间、位置、门店、人不能改；复核、当天改结果、合并照常。
--    联系方式打码是唯一例外：只能在 purge_checkin_contact() 里做，打过就不能撤回。
CREATE FUNCTION checkin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.code, NEW.client_id, NEW.store_id, NEW.salesperson_id, NEW.user_id, NEW.device_time,
      NEW.server_time, NEW.lng, NEW.lat, NEW.raw_lng, NEW.raw_lat, NEW.raw_crs, NEW.accuracy_m, NEW.distance_m,
      NEW.form_template_id)
     IS DISTINCT FROM
     (OLD.id, OLD.code, OLD.client_id, OLD.store_id, OLD.salesperson_id, OLD.user_id, OLD.device_time,
      OLD.server_time, OLD.lng, OLD.lat, OLD.raw_lng, OLD.raw_lat, OLD.raw_crs, OLD.accuracy_m, OLD.distance_m,
      OLD.form_template_id) THEN
    RAISE EXCEPTION '打卡的时间、位置、门店、人不能改' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.contact_purged_at IS NOT NULL AND (
       NEW.contact_purged_at IS DISTINCT FROM OLD.contact_purged_at
       OR NEW.answers->'contact_name' IS DISTINCT FROM OLD.answers->'contact_name'
       OR NEW.answers->'contact' IS DISTINCT FROM OLD.answers->'contact') THEN
    RAISE EXCEPTION '联系方式已清除，不能再改' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.contact_purged_at IS NULL AND NEW.contact_purged_at IS NOT NULL
     AND coalesce(current_setting('fieldops.purge', true), '') <> 'on' THEN
    RAISE EXCEPTION '联系方式只能由清除任务打码' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER checkin_guard BEFORE UPDATE ON checkin FOR EACH ROW EXECUTE FUNCTION checkin_guard();
--> statement-breakpoint

-- 打码：把清单里的称呼、联系方式改成“已清除”，记操作日志
CREATE FUNCTION purge_checkin_contact(p_checkin_id bigint, p_note text) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  old_answers jsonb;
BEGIN
  SELECT answers INTO old_answers FROM checkin WHERE id = p_checkin_id AND contact_purged_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM set_config('fieldops.purge', 'on', true);
  UPDATE checkin
     SET answers = answers
                   || CASE WHEN answers ? 'contact_name' THEN jsonb_build_object('contact_name', '已清除') ELSE '{}'::jsonb END
                   || CASE WHEN answers ? 'contact' THEN jsonb_build_object('contact', '已清除') ELSE '{}'::jsonb END,
         contact_purged_at = now()
   WHERE id = p_checkin_id;
  PERFORM set_config('fieldops.purge', 'off', true);
  INSERT INTO audit_log (table_name, row_id, action, before, after, note)
  VALUES ('checkin', p_checkin_id::text, 'purge',
          jsonb_build_object('contact_name', old_answers ? 'contact_name', 'contact', old_answers ? 'contact'),
          NULL, p_note);
  RETURN true;
END $$;
--> statement-breakpoint

-- 4. 照片、录音的到期日 = 拍摄 / 录制当天（上海时区）+ 保留天数。天数取 setting 当前版本，没有就用下面的演示值。
CREATE FUNCTION media_retention_days() RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT (value #>> '{}')::integer FROM setting
                    WHERE key = 'media_retention_days' AND valid_from <= now()
                    ORDER BY version DESC LIMIT 1), 90)
$$;
--> statement-breakpoint
CREATE FUNCTION photo_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.expires_on := (NEW.taken_at AT TIME ZONE 'Asia/Shanghai')::date + media_retention_days();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER photo_expiry BEFORE INSERT OR UPDATE OF taken_at ON photo FOR EACH ROW EXECUTE FUNCTION photo_expiry();
--> statement-breakpoint
CREATE FUNCTION recording_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.expires_on := (NEW.started_at AT TIME ZONE 'Asia/Shanghai')::date + media_retention_days();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER recording_expiry BEFORE INSERT OR UPDATE OF started_at ON recording FOR EACH ROW EXECUTE FUNCTION recording_expiry();
--> statement-breakpoint

-- 5. 品牌组：人工调整优先，月度重采的自动归组不冲掉
CREATE FUNCTION store_brand_manual_wins() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source = 'auto' AND EXISTS (
       SELECT 1 FROM store_brand WHERE store_id = NEW.store_id AND source = 'manual' AND valid_to IS NULL) THEN
    RAISE EXCEPTION '门店 % 的品牌组是人工调整的，自动归组不能覆盖', NEW.store_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER store_brand_manual_wins BEFORE INSERT ON store_brand FOR EACH ROW EXECUTE FUNCTION store_brand_manual_wins();
--> statement-breakpoint

-- 6. 可读编号的序号：每类一个序列，编号 = 城市前缀-类别字母-序号
CREATE SEQUENCE code_seq_user;
--> statement-breakpoint
CREATE SEQUENCE code_seq_salesperson;
--> statement-breakpoint
CREATE SEQUENCE code_seq_store;
--> statement-breakpoint
CREATE SEQUENCE code_seq_customer;
--> statement-breakpoint
CREATE SEQUENCE code_seq_checkin;
--> statement-breakpoint
CREATE SEQUENCE code_seq_handover;
--> statement-breakpoint
CREATE SEQUENCE code_seq_store_report;
