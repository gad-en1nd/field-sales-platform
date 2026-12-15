// 日记录与周报的算法。纯函数：路由把一周的数据取齐后交给这里算。
// 与 shared/visit.ts 同口径（服务端不引 shared，几项常量在这里各留一份）。

/** 清单字段，完整度 = 填了的项 ÷ 全部项 */
export const FORM_IDS = ["contact_name", "contact", "milk", "vol", "src", "need"] as const;
const filled = (v: unknown) => Array.isArray(v) ? v.length > 0 : !!(v && String(v).trim());
export const fullness = (a: Record<string, unknown> | null | undefined) => a ? FORM_IDS.filter((k) => filled(a[k])).length / FORM_IDS.length : 0;

/** 见到负责人 */
const MET = ["meet_yes", "meet_no", "follow", "c_met"];
const LANES = ["1", "2", "3", "4", "5", "m"];

export type RCheck = {
  id: number; code: string; spId: number; storeId: number; time: Date; date: string; day: number; // day：本周第几天 0–6
  review: string; flags: string[]; inPlan: boolean; planItemId: number | null;
  lng: number | null; lat: number | null; storeLng: number; storeLat: number;
  distanceM: number | null; accuracyM: number | null; note: string | null;
  result: string | null; gapReason: string | null; promisedDate: string | null; answers: Record<string, unknown>;
};
export type RItem = { id: number; spId: number; storeId: number; storeName: string; lane: string; reason: string | null; source: string; salesEdit?: string | null; day: number };
export type RRec = { spId: number; storeId: number; date: string; checkinId: number | null; seconds: number };

export const valid = (c: RCheck) => c.review !== "驳回"; // 待复核也先按有效处理

/** 两点直线距离（米） */
export function meters(a: [number, number], b: [number, number]) {
  const R = 6371000, rad = Math.PI / 180, dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const tally = (xs: string[]) => Object.entries(xs.reduce<Record<string, number>>((o, x) => (o[x] = (o[x] ?? 0) + 1, o), {})).sort((a, b) => b[1] - a[1]);
const avg = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const asList = (v: unknown) => Array.isArray(v) ? v.map(String) : filled(v) ? [String(v)] : [];

/**
 * 一周的数据。today：今天是本周第几天（0–6）；往周为 7。
 * checks 只含本周、本城的打卡；profileMilk 是门店档案里的现用牛奶（每家店最近一次填过的）。
 */
export class WeekData {
  constructor(
    readonly today: number,
    readonly checks: RCheck[],
    readonly items: RItem[],
    readonly recs: RRec[],
    readonly quota: Map<number, number[]>,
    readonly profileMilk: Map<number, unknown>,
  ) {}

  /** 一张卡的完成：本周这家店最早一次有效打卡（提前跑别天的店也算完成）；计划外打卡要运营补入后才算 */
  doneDay(it: RItem) {
    const cs = this.checks.filter((c) => valid(c) && (c.planItemId === it.id || (c.storeId === it.storeId && c.inPlan)));
    return cs.length ? Math.min(...cs.map((c) => c.day)) : null;
  }
  /** 卡显示在哪天：已打卡的在实际打卡那天；没跑的过了安排日顺延到今天 */
  dispDay(it: RItem) {
    return this.doneDay(it) ?? Math.max(it.day, this.today);
  }
  /** 某人某天的有效拜访：同店同日合并，留最后一次 */
  visitsOn(sp: number, d: number) {
    const vs = this.checks.filter((c) => c.spId === sp && c.day === d && valid(c)).sort((a, b) => a.time.getTime() - b.time.getTime());
    return vs.filter((c, i) => !vs.slice(i + 1).some((x) => x.storeId === c.storeId));
  }
  recsOf(c: RCheck) {
    return this.recs.filter((r) => r.checkinId === c.id || (r.storeId === c.storeId && r.spId === c.spId && r.date === c.date));
  }
  quotaOf(sp: number) {
    return this.quota.get(sp) ?? [0, 0, 0, 0, 0, 0, 0];
  }
  /** 某天要显示的卡：过去的日子按原安排，今天以后按顺延后的 */
  itemsOn(sp: number, d: number) {
    return this.items.filter((it) => it.spId === sp && (d < this.today ? it.day === d : this.dispDay(it) === d));
  }

  /** 日记录 */
  dayStat(sp: number, d: number) {
    const plan = this.itemsOn(sp, d), all = this.checks.filter((c) => c.spId === sp && c.day === d), vs = this.visitsOn(sp, d);
    const doneBy = plan.filter((it) => { const x = this.doneDay(it); return x != null && x <= d; }).length;
    const rs = this.recs.filter((r) => r.spId === sp && r.date === this.dateOf(d));
    const seq = all.filter(valid).sort((a, b) => a.time.getTime() - b.time.getTime())
      .map((c): [number, number] => c.lat != null && c.lng != null ? [c.lng, c.lat] : [c.storeLng, c.storeLat]);
    return {
      plan: plan.length, doneBy, visits: vs.length, outPlan: vs.filter((c) => !c.inPlan).length,
      pending: all.filter((c) => c.review === "待复核").length, rejected: all.filter((c) => c.review === "驳回").length,
      results: tally(vs.map((c) => c.result ?? "—")), full: avg(vs.map((c) => fullness(c.answers))),
      recN: rs.length, recSeconds: rs.reduce((t, r) => t + r.seconds, 0),
      km: seq.reduce((t, x, i) => t + (i ? meters(seq[i - 1]!, x) : 0), 0),
    };
  }
  private dates: string[] = [];
  withDates(ds: string[]) { this.dates = ds; return this; }
  dateOf(d: number) { return this.dates[d] ?? ""; }

  /** 周报五块；sps 一人是个人周报，多人是整体周报 */
  weekStat(sps: number[]) {
    const items = this.items.filter((it) => sps.includes(it.spId)), done = (it: RItem) => this.doneDay(it) != null;
    const vs = sps.flatMap((sp) => [0, 1, 2, 3, 4, 5, 6].flatMap((d) => this.visitsOn(sp, d)));
    const wk = this.checks.filter((c) => sps.includes(c.spId)), n = (r: string[]) => vs.filter((c) => c.result && r.includes(c.result)).length;
    const left = items.filter((it) => !done(it));
    const seen = [...new Set(vs.map((c) => c.storeId))];
    return {
      cap: sps.reduce((t, sp) => t + this.quotaOf(sp).reduce((a, b) => a + b, 0), 0),
      planN: items.length, doneN: items.filter(done).length, outPlan: vs.filter((c) => !c.inPlan).length, visits: vs.length,
      lanes: LANES.map((l) => { const xs = items.filter((it) => it.lane === l); return { lane: l, done: xs.filter(done).length, total: xs.length }; }).filter((x) => x.total),
      pendRate: wk.length ? wk.filter((c) => c.flags.length).length / wk.length : null, rejected: wk.filter((c) => c.review === "驳回").length,
      full: avg(vs.map((c) => fullness(c.answers))), recRate: vs.length ? vs.filter((c) => this.recsOf(c).length).length / vs.length : null,
      met: n(MET), yes: n(["meet_yes"]), follow: n(["follow"]), refused: n(["refused"]), absent: n(["absent", "c_absent"]),
      gaps: tally(vs.map((c) => c.gapReason).filter((x): x is string => !!x)),
      needs: tally(vs.flatMap((c) => asList(c.answers.need)).filter((x) => x !== "暂无")),
      milk: tally(seen.flatMap((s) => asList(this.profileMilk.get(s)))),
      must: left.filter((it) => it.lane === "1" || it.lane === "2").map((it) => ({ spId: it.spId, store: it.storeName })),
      back: left.filter((it) => it.lane !== "1" && it.lane !== "2").length,
      follows: vs.filter((c) => c.result === "follow" && c.promisedDate).map((c) => ({ storeId: c.storeId, date: c.promisedDate! })),
    };
  }
}
export type WeekStat = ReturnType<WeekData["weekStat"]>;
export type DayStat = ReturnType<WeekData["dayStat"]>;
