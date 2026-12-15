import { and, asc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { createDb, type Db } from "../db/client.ts";
import { photo, recording } from "../db/schema/index.ts";
import { getSetting } from "../domain/settings.ts";
import { ymd } from "../domain/week.ts";
import { isMain } from "../main-guard.ts";
import { cleanAbandonedRecordings } from "../media/audio.ts";
import { cleanUnclaimedUploads } from "../media/photo-upload.ts";
import { isCurrentMediaKey, mediaStore } from "../media/store.ts";

async function expireMedia(db: Db, table: typeof photo | typeof recording, now: Date, dryRun: boolean) {
  const due = and(isNull(table.deletedAt), lte(table.expiresOn, ymd(now)));
  const kind = table === recording ? "audio" : "photo";
  let last = 0, count = 0, skipped = 0;
  for (;;) {
    const rows = await db.transaction(async (t) => {
      const query = t.select({ id: table.id, key: table.objectKey }).from(table)
        .where(and(due, gt(table.id, last))).orderBy(asc(table.id)).limit(100);
      const rows = dryRun ? await query : await query.for("update", { skipLocked: true });
      for (const r of rows) {
        if (r.key !== null) {
          if (!isCurrentMediaKey(kind, r.key)) skipped++;
          else if (!dryRun) await mediaStore().remove(r.key);
        }
        if (dryRun) continue;
        if (table === recording) {
          await t.update(recording).set({ deletedAt: now, transcript: null }).where(eq(recording.id, r.id));
        } else {
          await t.update(photo).set({ deletedAt: now }).where(eq(photo.id, r.id));
        }
      }
      return rows;
    });
    if (!rows.length) return { count, skipped };
    count += rows.length;
    last = rows.at(-1)!.id;
  }
}

async function expireContacts(db: Db, today: string, dryRun: boolean) {
  const { value: years } = await getSetting(db, "contact_purge_years");
  const { value: lapseDays } = await getSetting(db, "lapsed_days");
  return db.transaction(async (t) => {
    const eligible = sql`
      with latest_order as (
        select cs.store_id, max(m.last_order_date) as last_order, max(lp.period_end) as period_end
        from customer_store cs
        join store s on s.id = cs.store_id
        join customer c on c.id = cs.customer_id and c.city_id = s.city_id
        join ledger_period lp on lp.city_id = s.city_id
        join customer_month m on m.customer_id = c.id and m.last_order_date <= lp.period_end
        where cs.valid_to is null and c.kind in ('终端', '终端·连锁账户')
        group by cs.store_id
      ), last_visit as (
        select distinct on (store_id) store_id, device_time, gap_reason
        from checkin
        where merged_into_id is null and review_status <> '驳回'
        order by store_id, device_time desc, id desc
      ), eligible as (
        select k.id from checkin k
        join store s on s.id = k.store_id
        left join latest_order o on o.store_id = s.id
        left join last_visit v on v.store_id = s.id
        where (
          (s.status = '下线' and ((s.offline_at at time zone 'Asia/Shanghai')::date + make_interval(years => ${years}))::date <= ${today}::date)
          or (o.period_end - o.last_order > ${lapseDays}
            and (o.last_order + ${lapseDays}::int + 1 + make_interval(years => ${years}))::date <= ${today}::date)
          or (v.gap_reason = '已关店' and ((v.device_time at time zone 'Asia/Shanghai')::date + make_interval(years => ${years}))::date <= ${today}::date
            and (o.last_order is null or o.last_order <= (v.device_time at time zone 'Asia/Shanghai')::date))
        ) and (
          (k.contact_purged_at is null and k.answers ?| array['contact_name', 'contact'])
          or exists (
            select 1 from checkin_edit e where e.checkin_id = k.id and e.field = 'answers'
              and (e.old_value is distinct from redact_checkin_answers(e.old_value)
                or e.new_value is distinct from redact_checkin_answers(e.new_value))
          )
        )
      )`;
    const count = dryRun
      ? await t.execute<{ n: number }>(sql`${eligible} select count(*)::int as n from eligible`)
      : await t.execute<{ n: number }>(sql`${eligible}
          select count(*) filter (where purge_checkin_contact(id, '联系方式到期清除'))::int as n from eligible`);
    return count.rows[0]!.n;
  });
}

export async function runRetention(db: Db, { now = new Date(), dryRun = false } = {}) {
  const photos = await expireMedia(db, photo, now, dryRun);
  const recordings = await expireMedia(db, recording, now, dryRun);
  const contacts = await expireContacts(db, ymd(now), dryRun);
  const uploads = await cleanUnclaimedUploads(db, now, dryRun);
  return {
    photos: photos.count,
    recordings: recordings.count,
    contacts,
    uploads: uploads.count,
    drafts: await cleanAbandonedRecordings(db, now, dryRun),
    skippedObjects: photos.skipped + recordings.skipped + uploads.skipped,
    failedUploads: uploads.failed,
  };
}

if (isMain(import.meta.url)) {
  const { db, pool } = createDb();
  try {
    const result = await runRetention(db, { dryRun: process.argv.includes("--dry-run") });
    console.log(JSON.stringify(result));
    console.log(`跳过 ${result.skippedObjects} 个非本环境/旧格式对象`);
  } catch {
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
