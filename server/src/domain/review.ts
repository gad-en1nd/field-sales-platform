/**
 * 打卡此刻的复核状态：待复核超过 review_auto_days 天没审，算“超时自动通过”。
 * 懒判断，不用定时任务；运营端、销售端“我的记录”都用这一个函数。
 */
export function reviewStatusAt(c: { reviewStatus: string; serverTime: Date }, autoDays: number, now = new Date()) {
  if (c.reviewStatus !== "待复核") return c.reviewStatus;
  return now.getTime() - c.serverTime.getTime() >= autoDays * 86400_000 ? "超时自动通过" : "待复核";
}

/** 自动通过的时刻 */
export const autoPassAt = (serverTime: Date, autoDays: number) => new Date(serverTime.getTime() + autoDays * 86400_000);
