-- 入库日与拍摄 / 录制日取较晚的一天（上海时区）。仅影响触发器之后处理的行。
CREATE OR REPLACE FUNCTION photo_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.expires_on := greatest((NEW.taken_at AT TIME ZONE 'Asia/Shanghai')::date,
                             (NEW.created_at AT TIME ZONE 'Asia/Shanghai')::date) + media_retention_days();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION recording_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.expires_on := greatest((NEW.started_at AT TIME ZONE 'Asia/Shanghai')::date,
                             (NEW.created_at AT TIME ZONE 'Asia/Shanghai')::date) + media_retention_days();
  RETURN NEW;
END $$;
