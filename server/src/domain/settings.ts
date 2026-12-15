import { desc, eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { setting } from "../db/schema/index.ts";

/**
 * 阈值与规则的默认值（后台可配、按版本存）。库里没有某个键时用这里的值。
 * 只有总部管理员能改；改一次加一个版本，计划和信号记下用的哪一版。
 */
export const DEFAULT_SETTINGS = {
  checkin_radius_m: { value: 300, note: "到店打卡判正常的距离" },
  cooldown_days: { value: 5, note: "拜访后多少天内不再推" },
  lapsed_days: { value: 45, note: "“曾经合作”：最后下单距期末超过多少天" },
  media_retention_days: { value: 90, note: "照片、录音从拍摄 / 录制当天起保留多少天" },
  contact_purge_years: { value: 1, note: "门店流失或下线满几年清掉联系方式" },
  late_upload_hours: { value: 36, note: "补传超过多少小时标“补传过晚”" },
  accuracy_max_m: { value: 150, note: "定位精度超过多少米标“定位不准”" },
  trip_km: { value: 2, note: "行程异常：和本人上一次打卡相距超过多少公里" },
  trip_kmh: { value: 80, note: "行程异常：且折算时速超过多少公里" },
  photo_gap_min: { value: 15, note: "门头照拍摄时间与打卡时间相差超过多少分钟标“照片时间不符”" },
  review_auto_days: { value: 5, note: "待复核多少天没审自动通过" },
  day_quota: { value: [4, 4, 4, 4, 4, 0, 0], note: "每人每天的默认名额，周一到周日；运营没单独设时用" },
  login_max_failures: { value: 6, note: "连续输错几次锁定" },
  login_lock_minutes: { value: 20, note: "锁定多少分钟" },
  session_days: { value: 14, note: "登录状态保持多少天" },
  // 账本信号
  stable_days: { value: 4, note: "期内至少几个订货日算“稳定订货”，才算平均间隔" },
  warn_gap_mult: { value: 2.5, note: "保供预警：距最后订货超过平均间隔的几倍" },
  warn_min_gap_days: { value: 10, note: "保供预警：且超过多少天" },
  drop_ratio: { value: 0.4, note: "用量下滑：最近一月奶箱数比此前月均降多少" },
  boost_ratio: { value: 0.6, note: "增强：月均用奶低于同城中位数的几成" },
  boost_min_days: { value: 3, note: "增强：期内至少订货几天" },
  milk_box_tiers: { value: [5, 10, 20], note: "月用奶档位上限：≤5 / 6–10 / 11–20 / >20 箱" },
} as const;
/** 每人每天名额的上限（演示值）；前端在 shared/checkin.ts 有同名的一份，一起改 */
export const QUOTA_MAX = 25;
export type SettingKey = keyof typeof DEFAULT_SETTINGS;

export async function getSetting<T = number>(db: Db, key: SettingKey): Promise<{ value: T; version: number }> {
  const [row] = await db.select().from(setting).where(eq(setting.key, key)).orderBy(desc(setting.version)).limit(1);
  if (row && row.validFrom <= new Date()) return { value: row.value as T, version: row.version };
  return { value: DEFAULT_SETTINGS[key].value as T, version: 0 };
}

/** 把默认值写成第 1 版（已有的键不动） */
export async function seedDefaultSettings(db: Db) {
  const rows = Object.entries(DEFAULT_SETTINGS).map(([key, v]) => ({ key, version: 1, value: v.value, note: v.note }));
  const r = await db.insert(setting).values(rows).onConflictDoNothing().returning({ id: setting.id });
  return r.length;
}
