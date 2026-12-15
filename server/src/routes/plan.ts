import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, notInArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { openAt } from "../access/actor.ts";
import { audit } from "../access/audit.ts";
import { type Actor, canDoOps } from "../access/policy.ts";
import { actorOf, deny, HttpError, notFound } from "../app.ts";
import type { Db } from "../db/client.ts";
import {
  checkin, customerMonth, customerStore, district, districtOwner, ledgerPeriod, plan, planItem, quota, salesperson, skip, store, storeMonth,
} from "../db/schema/index.ts";
import { assignDays, candidates, ensurePlan, lockSp, opsSignals, quotaOf } from "../domain/plan.ts";
import { asOf, draftOpensAt, isoWeekday, mondayAt, ymd } from "../domain/week.ts";
import { QUOTA_MAX } from "../domain/settings.ts";
import { WINDOW } from "./data.ts";
import { cityByCode } from "./geo.ts";

const DAY = 86400_000;
const tx = <T>(db: Db, f: (t: Db) => Promise<T>) => db.transaction((t) => f(t as unknown as Db));
/** 不在计划里的卡：跳过的、交接转出的、移出的、挤回候选池的 */
const DEAD = ["跳过", "失效"];
const LAPSED = ["交接转出", "区县改为未分配"];
const LANE_ORDER = ["1", "2", "3", "4", "5", "m"];

export type Week = { monday: string; mon: Date; current: boolean; from: number };
/** week=cur 本周、next 下周（到生成日才有草稿） */
export function weekOf(w: string | undefined, now: Date): Week {
  const cur = mondayAt(now);
  if (w === "next") return { monday: ymd(mondayAt(now, 1)), mon: mondayAt(now, 1), current: false, from: 0 };
  if (w && w !== "cur") throw new HttpError(400, "bad_request", "week 只能是 cur 或 next");
  return { monday: ymd(cur), mon: cur, current: true, from: isoWeekday(now) - 1 };
}
export const nextOpen = (now: Date) => now >= draftOpensAt(mondayAt(now));

async function spOf(db: Db, code: string, cityId: number) {
  const [s] = await db.select().from(salesperson).where(eq(salesperson.code, code));
  if (!s || s.cityId !== cityId) throw notFound("没有这位销售");
  return s;
}

/** 一份计划里还在的卡，按显示的那天和顺序排好；已打卡的带上打卡日 */
export async function liveItems(db: Db, planId: number, w: Week) {
  const its = await db.select().from(planItem).where(and(eq(planItem.planId, planId), notInArray(planItem.status, DEAD)))
    .orderBy(asc(planItem.seq), asc(planItem.id));
  const end = new Date(w.mon.getTime() + 7 * DAY);
  const cs = its.length ? await db.select({ s: checkin.storeId, item: checkin.planItemId, t: checkin.deviceTime, r: checkin.reviewStatus, inPlan: checkin.inPlan }).from(checkin)
    .where(and(inArray(checkin.storeId, its.map((i) => i.storeId)), ne(checkin.reviewStatus, "驳回"), gte(checkin.deviceTime, w.mon), lt(checkin.deviceTime, end)))
    .orderBy(asc(checkin.deviceTime)) : [];
  return its.map((it) => {
    // 计划外打卡不算这张卡完成，要运营审核后补入
    const c = cs.find((x) => x.item === it.id) ?? cs.find((x) => x.s === it.storeId && x.inPlan);
    const doneDay = c ? Math.floor((c.t.getTime() - w.mon.getTime()) / DAY) : null;
    const day = (it.weekday ?? 1) - 1;
    return { it, day, doneDay, review: c?.r ?? null, disp: doneDay ?? Math.max(day, w.from) };
  }).sort((a, b) => a.disp - b.disp || (a.it.seq ?? 0) - (b.it.seq ?? 0) || a.it.id - b.it.id);
}
type Live = Awaited<ReturnType<typeof liveItems>>[number];

/** 按给定顺序重写顺序号；day 给了的改到那天 */
export async function rewrite(db: Db, xs: { id: number; seq: number | null; weekday: number | null }[], order: number[], days?: Map<number, number>) {
  for (let i = 0; i < order.length; i++) {
    const it = xs.find((x) => x.id === order[i])!, d = days?.get(it.id);
    const set: { seq?: number; weekday?: number } = {};
    if (it.seq !== i) set.seq = i;
    if (d != null && it.weekday !== d + 1) set.weekday = d + 1;
    if (Object.keys(set).length) await db.update(planItem).set(set).where(eq(planItem.id, it.id));
  }
}

/** 第 d 天还能用的“挤卡”对象：那天（或全周）最后一张不是 ①、不是手动、没打卡的 */
const victimOf = (xs: Live[], d?: number) => [...xs].reverse().find((x) => (d == null || x.disp === d) && x.it.lane !== "1" && x.it.source !== "手动" && x.doneDay == null) ?? null;

/** 直线距离（米） */
const meters = (a: { lng: number; lat: number }, b: { lng: number; lat: number }) => {
  const R = 6371000, r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/** 顺路：最近邻 + 2-opt，直线距离，返回点的顺序 */
export function routeOrder(pts: { lng: number; lat: number }[]) {
  const n = pts.length;
  if (n < 3) return [...Array(n).keys()];
  const d = (a: number, b: number) => meters(pts[a]!, pts[b]!), len = (o: number[]) => o.reduce((t, v, i) => t + (i ? d(o[i - 1]!, v) : 0), 0);
  let best: number[] | null = null;
  for (let st = 0; st < n; st++) {
    const o = [st], left = new Set([...Array(n).keys()].filter((i) => i !== st));
    while (left.size) { const l = o.at(-1)!; let m = -1; for (const j of left) if (m < 0 || d(l, j) < d(l, m)) m = j; o.push(m); left.delete(m); }
    if (!best || len(o) < len(best)) best = o;
  }
  for (let imp = true; imp;) {
    imp = false;
    for (let i = 1; i < n - 1; i++) for (let j = i + 1; j < n; j++) {
      const o = best!.slice(0, i).concat(best!.slice(i, j + 1).reverse(), best!.slice(j + 1));
      if (len(o) < len(best!) - 1) { best = o; imp = true; }
    }
  }
  return best!;
}

/**
 * 本周计划：运营给每位销售排，本周 / 下周草稿可切换。销售也能自己排本周和下周草稿（见 sales.ts）。
 * 改动都在“今天及以后”：今天以前的日子不能排，已打卡的卡不能挪。
 */
export const planRoutes = (db: Db) => async (app: FastifyInstance) => {
  /** 校验城市、权限、周，取到这个人这周的计划（到点该做的事补做）；可改的才给 */
  async function open(t: Db, req: { query?: unknown; body?: unknown }, src: "query" | "body", needPlan = true) {
    const q = z.object({ city: z.string(), sp: z.string(), week: z.string().optional() }).parse(src === "query" ? req.query : req.body);
    const c = await cityByCode(t, q.city);
    const a = actorOf(req as never);
    if (!canDoOps(a, "plan.manage", c.id)) throw deny("只有本城运营能排计划");
    const now = new Date(), w = weekOf(q.week, now);
    const sp = await spOf(t, q.sp, c.id);
    if (!w.current && !nextOpen(now)) {
      if (needPlan) throw new HttpError(409, "conflict", "下周草稿还没到生成的日子");
      return { c, a, now, w, sp, p: null };
    }
    const p = await ensurePlan(t, c.id, sp.id, w.monday, now);
    if (!p && needPlan) throw new HttpError(409, "conflict", "这一周还没有计划");
    return { c, a, now, w, sp, p };
  }

  app.get("/api/ops/plan", async (req) => {
    const q = z.object({ city: z.string(), sp: z.string().optional(), week: z.string().optional() }).parse(req.query);
    const c = await cityByCode(db, q.city);
    const a = actorOf(req);
    if (!canDoOps(a, "plan.manage", c.id)) throw deny("只有本城运营能排计划");
    const now = new Date(), w = weekOf(q.week, now), at = w.current ? now : w.mon;
    const sps = await db.select().from(salesperson).where(and(eq(salesperson.cityId, c.id), eq(salesperson.status, "在职"))).orderBy(salesperson.code);
    const owners = await db.select({ spId: districtOwner.salespersonId, id: district.id, name: district.name }).from(districtOwner)
      .innerJoin(district, eq(district.id, districtOwner.districtId))
      .where(and(eq(district.cityId, c.id), openAt(districtOwner.validFrom, districtOwner.validTo, at))).orderBy(district.code);
    // 有片区的排前
    const people = [...sps].sort((x, y) => +!owners.some((o) => o.spId === x.id) - +!owners.some((o) => o.spId === y.id));
    const one = q.sp ? people.find((s) => s.code === q.sp) : people[0];
    if (!one) throw notFound("没有这位销售");
    const open = w.current || nextOpen(now);

    // 每个人的计划都在这里补做（发布、结算、生成），名额条和人名旁边的数才对得上
    const plans = new Map<number, typeof plan.$inferSelect | null>();
    if (open) for (const s of people) plans.set(s.id, await tx(db, (t) => ensurePlan(t, c.id, s.id, w.monday, now)));
    const counts = new Map((await db.select({ p: planItem.planId, n: sql<number>`count(*)::int` }).from(planItem)
      .where(and(inArray(planItem.planId, [...plans.values()].map((p) => p?.id ?? -1).concat(-1)), notInArray(planItem.status, DEAD))).groupBy(planItem.planId)).map((x) => [x.p, x.n]));

    const p = plans.get(one.id) ?? null;
    const q7 = await quotaOf(db, one.id, w.monday);
    let body = null;
    if (p) {
      const xs = await liveItems(db, p.id, w);
      const sids = xs.map((x) => x.it.storeId).concat(-1);
      const ss = await db.select({ s: store, dn: district.name }).from(store).leftJoin(district, eq(district.id, store.districtId)).where(inArray(store.id, sids));
      const snaps = await db.select({ s: storeMonth.storeId, paused: storeMonth.paused, m: storeMonth.month }).from(storeMonth)
        .where(inArray(storeMonth.storeId, sids)).orderBy(desc(storeMonth.month));
      // 月均用奶走势：门店对上的客户，最近 WINDOW 个月逐月箱数
      const cm = await db.select({ s: customerStore.storeId, m: customerMonth.month, box: customerMonth.milkBox }).from(customerStore)
        .innerJoin(customerMonth, eq(customerMonth.customerId, customerStore.customerId))
        .where(and(inArray(customerStore.storeId, sids), isNull(customerStore.validTo))).orderBy(asc(customerMonth.month));
      const months = [...new Set(cm.map((x) => x.m))].slice(-WINDOW);
      const fromSp = new Map(sps.map((s) => [s.id, s.name]));
      const [lp] = await db.select({ end: ledgerPeriod.periodEnd }).from(ledgerPeriod).where(eq(ledgerPeriod.cityId, c.id));
      const dead = await db.select({ it: planItem, name: store.name }).from(planItem).innerJoin(store, eq(store.id, planItem.storeId))
        .where(and(eq(planItem.planId, p.id), inArray(planItem.status, DEAD))).orderBy(asc(planItem.id));
      body = {
        status: p.status, publishedAt: p.publishedAt, routeSorted: p.routeSorted,
        items: xs.map(({ it, day, disp, doneDay, review }) => {
          const s = ss.find((x) => x.s.id === it.storeId)!, mb = months.map((m) => cm.filter((x) => x.s === it.storeId && x.m === m).reduce((t, x) => t + Number(x.box), 0));
          return {
            id: it.id, store: { code: s.s.code, name: s.s.name, lng: s.s.lng, lat: s.s.lat, bizType: s.s.bizType, district: s.dn, status: s.s.status,
              paused: !!snaps.find((x) => x.s === it.storeId)?.paused },
            lane: it.lane, reason: asOf(it.reason, lp?.end), source: it.source, salesEdit: it.salesEdit, fromSp: it.fromSpId ? fromSp.get(it.fromSpId) ?? null : null, carried: !!it.carriedFromItemId && it.source !== "交接",
            day, disp, done: doneDay != null ? { day: doneDay, review } : null,
            milk: cm.some((x) => x.s === it.storeId) ? { months: mb, avg: mb.length ? Math.round((mb.reduce((t, v) => t + v, 0) / mb.length) * 10) / 10 : 0 } : null,
          };
        }),
        skipped: dead.filter((x) => x.it.status === "跳过").map((x) => ({ id: x.it.id, name: x.name, lane: x.it.lane })),
        lapsed: dead.filter((x) => x.it.status === "失效" && LAPSED.includes(x.it.invalidReason ?? "")).map((x) => x.name),
      };
    }
    return {
      week: { monday: w.monday, dates: [0, 1, 2, 3, 4, 5, 6].map((d) => ymd(new Date(w.mon.getTime() + d * DAY))), today: w.current ? w.from : -1, current: w.current,
        open, nextOpen: nextOpen(now) },
      people: people.map((s) => ({
        code: s.code, name: s.name, color: s.color, avatarChar: s.avatarChar,
        areas: owners.filter((o) => o.spId === s.id).map((o) => o.name), districtIds: owners.filter((o) => o.spId === s.id).map((o) => o.id),
        n: counts.get(plans.get(s.id)?.id ?? -1) ?? 0,
      })),
      sp: one.code, quota: q7, plan: body,
      opsSignals: await opsSignals(db, c.id),
    };
  });

  // 改名额：每天的名额、一周的总数都能自由改。传整周 7 天的新名额，或某天 ±1。
  // 某天加了 n 家：从候选里按泳道顺序补 n 张放到那天；某天减到比已排的少：挤掉那天优先级最低的（回候选池、不记跳过），
  // 剩下的是 ①、手动或已打卡的就不挤，标“超名额”。只动名额变小的那天，其他天原来超名额也不碰
  app.post("/api/ops/plan/quota", async (req) => {
    const b = z.object({
      day: z.number().int().min(0).max(6).optional(), delta: z.union([z.literal(1), z.literal(-1)]).optional(),
      quota: z.array(z.number().int().min(0).max(QUOTA_MAX)).length(7).optional(),
    }).parse(req.body);
    return tx(db, async (t) => {
      const { c, a, now, w, sp, p } = await open(t, req, "body");
      const old = await quotaOf(t, sp.id, w.monday);
      let q7: number[];
      if (b.quota) q7 = [...b.quota];
      else if (b.day != null && b.delta) { q7 = [...old]; q7[b.day] = q7[b.day]! + b.delta; if (q7[b.day]! < 0) throw new HttpError(409, "conflict", "这天名额已经是 0"); }
      else throw new HttpError(400, "bad_request", "要给 quota，或 day 和 delta");
      for (let d = 0; d < w.from; d++) if (q7[d] !== old[d]) throw new HttpError(409, "conflict", "今天以前的日子不能改");
      const row = { d1: q7[0]!, d2: q7[1]!, d3: q7[2]!, d4: q7[3]!, d5: q7[4]!, d6: q7[5]!, d7: q7[6]! };
      await t.insert(quota).values({ salespersonId: sp.id, weekMonday: w.monday, ...row, createdBy: a.userId })
        .onConflictDoUpdate({ target: [quota.salespersonId, quota.weekMonday], set: row });
      const xs = await liveItems(t, p!.id, w);
      const names = async (ids: number[]) => new Map((await t.select({ id: store.id, name: store.name }).from(store).where(inArray(store.id, ids.concat(-1)))).map((x) => [x.id, x.name]));
      const added: { id: number; storeId: number; lane: string; day: number }[] = [], removed: { id: number; storeId: number; lane: string; day: number }[] = [], over: number[] = [];
      // 补卡
      const inc = q7.map((v, d) => v - old[d]!);
      if (inc.some((x) => x > 0)) {
        const have = new Set(xs.map((x) => x.it.storeId));
        const { items } = await candidates(t, c.id, sp.id, w.monday, w.current ? now : w.mon, 10_000);
        const pool = items.filter((x) => !have.has(x.storeId));
        let seq = Math.max(0, ...xs.map((x) => x.it.seq ?? 0)) + 1;
        for (let d = 0; d < 7; d++) for (let k = 0; k < inc[d]! && pool.length; k++) {
          const nx = pool.shift()!;
          const [it] = await t.insert(planItem).values({ planId: p!.id, storeId: nx.storeId, lane: nx.lane, reason: nx.reason, weekday: d + 1, seq: seq++, createdBy: a.userId }).returning();
          added.push({ id: it!.id, storeId: nx.storeId, lane: nx.lane, day: d });
        }
      }
      // 挤卡
      for (let d = w.from; d < 7; d++) {
        if (q7[d]! >= old[d]!) continue;
        const on = xs.filter((x) => x.disp === d);
        while (on.length > q7[d]!) {
          const v = victimOf(on);
          if (!v) { over.push(d); break; }
          await t.update(planItem).set({ status: "失效", invalidReason: "名额减少·回候选池" }).where(eq(planItem.id, v.it.id));
          removed.push({ id: v.it.id, storeId: v.it.storeId, lane: v.it.lane, day: d });
          on.splice(on.indexOf(v), 1);
        }
      }
      const nm = await names([...added, ...removed].map((x) => x.storeId));
      const named = (xs: typeof added) => xs.map(({ storeId, ...x }) => ({ ...x, name: nm.get(storeId) ?? "" }));
      await audit(t, a, { table: "quota", rowId: `${sp.id}:${w.monday}`, action: "update", before: old, after: q7 });
      return { quota: q7, old, added: named(added), removed: named(removed), over };
    });
  });

  // 撤销刚才那次改名额：名额改回去；补进来的卡收回（已打卡的留下），挤掉的卡放回
  app.post("/api/ops/plan/quota/undo", async (req) => {
    const ids = z.array(z.number().int()).max(300);
    const b = z.object({ quota: z.array(z.number().int().min(0).max(QUOTA_MAX)).length(7), added: ids, removed: ids }).parse(req.body);
    return tx(db, async (t) => {
      const { a, w, sp, p } = await open(t, req, "body");
      const cur = await quotaOf(t, sp.id, w.monday);
      for (let d = 0; d < w.from; d++) if (b.quota[d] !== cur[d]) throw new HttpError(409, "conflict", "今天以前的日子不能改");
      const row = { d1: b.quota[0]!, d2: b.quota[1]!, d3: b.quota[2]!, d4: b.quota[3]!, d5: b.quota[4]!, d6: b.quota[5]!, d7: b.quota[6]! };
      await t.update(quota).set(row).where(and(eq(quota.salespersonId, sp.id), eq(quota.weekMonday, w.monday)));
      const xs = await liveItems(t, p!.id, w);
      const kept: number[] = [];
      for (const id of b.added) {
        const x = xs.find((y) => y.it.id === id);
        if (!x) continue;
        if (x.doneDay != null) { kept.push(id); continue; }
        await t.update(planItem).set({ status: "失效", invalidReason: "撤销改名额" }).where(eq(planItem.id, id));
      }
      const back = b.removed.length ? await t.select().from(planItem).where(and(eq(planItem.planId, p!.id), inArray(planItem.id, b.removed), eq(planItem.invalidReason, "名额减少·回候选池"))) : [];
      const have = new Set(xs.filter((x) => !b.added.includes(x.it.id) || kept.includes(x.it.id)).map((x) => x.it.storeId));
      for (const it of back) if (!have.has(it.storeId)) await t.update(planItem).set({ status: "待拜访", invalidReason: null }).where(eq(planItem.id, it.id));
      await audit(t, a, { table: "quota", rowId: `${sp.id}:${w.monday}`, action: "update", before: cur, after: b.quota, note: "撤销改名额" });
      return { quota: b.quota, kept: kept.length };
    });
  });

  // 手动加一家店：只能加这位销售片区里的；名额满了先返回会被挤掉的那张，force 再挤
  app.post("/api/ops/plan/items", async (req) => {
    const b = z.object({ store: z.string(), day: z.number().int().min(0).max(6).optional(), force: z.boolean().optional() }).parse(req.body);
    return tx(db, async (t) => {
      const { c, a, now, w, sp, p } = await open(t, req, "body");
      const [s] = await t.select().from(store).where(eq(store.code, b.store));
      if (!s || s.cityId !== c.id) throw notFound("没有这家门店");
      const at = w.current ? now : w.mon;
      const [own] = await t.select().from(districtOwner).where(and(eq(districtOwner.districtId, s.districtId ?? -1), openAt(districtOwner.validFrom, districtOwner.validTo, at)));
      if (own?.salespersonId !== sp.id) throw new HttpError(409, "conflict", "这家店不在这位销售的片区里");
      if (s.status !== "在营" && s.status !== "疑似关店") throw new HttpError(409, "conflict", "这家店不在营业");
      if (s.scale === "全国连锁") throw new HttpError(409, "conflict", "全国连锁店不排计划");
      const xs = await liveItems(t, p!.id, w);
      if (xs.some((x) => x.it.storeId === s.id)) throw new HttpError(409, "conflict", "这家店已经在计划里");
      const q7 = await quotaOf(t, sp.id, w.monday), cap = q7.slice(w.from).reduce((x, y) => x + y, 0);
      const future = xs.filter((x) => x.doneDay == null || x.disp >= w.from);
      let squeezed = null;
      if (b.day != null && b.day < w.from) throw new HttpError(409, "conflict", "今天以前的日子不能排");
      if (future.length >= cap) {
        const v = (b.day != null ? victimOf(future, b.day) : null) ?? victimOf(future);
        const [vs] = v ? await t.select({ name: store.name }).from(store).where(eq(store.id, v.it.storeId)) : [];
        const victim = v ? { id: v.it.id, name: vs!.name, lane: v.it.lane, day: v.disp } : null;
        if (!b.force || !v) return { full: true, cap, n: future.length, victim };
        await t.update(planItem).set({ status: "失效", invalidReason: "被手动卡挤出·回候选池" }).where(eq(planItem.id, v.it.id));
        squeezed = victim;
      }
      const left = xs.filter((x) => x.it.id !== squeezed?.id);
      let day = b.day ?? null;
      if (day == null) { day = w.from; for (let d = w.from; d < 7; d++) if (left.filter((x) => x.disp === d).length < q7[d]!) { day = d; break; } }
      const [it] = await t.insert(planItem).values({ planId: p!.id, storeId: s.id, lane: "m", reason: null, weekday: day + 1, seq: 0, source: "手动", createdBy: a.userId }).returning();
      const order = left.filter((x) => x.disp <= day).map((x) => x.it.id).concat(it!.id, left.filter((x) => x.disp > day!).map((x) => x.it.id));
      await rewrite(t, [...left.map((x) => x.it), it!], order);
      await audit(t, a, { table: "plan_item", rowId: it!.id, action: "insert", after: it });
      // 本周已有计划外拜访的店：卡先按待拜访排，运营在打卡复核里补入后才算完成
      const [off] = await t.select({ code: checkin.code, t: checkin.deviceTime }).from(checkin)
        .where(and(eq(checkin.storeId, s.id), eq(checkin.inPlan, false), ne(checkin.reviewStatus, "驳回"), gte(checkin.deviceTime, w.mon), lt(checkin.deviceTime, new Date(w.mon.getTime() + 7 * DAY)))).limit(1);
      return { id: it!.id, day, squeezed, offPlan: off ? { code: off.code, day: Math.floor((off.t.getTime() - w.mon.getTime()) / DAY) } : null };
    });
  });

  /** 取一张卡并校验它所属的计划可改 */
  async function itemOpen(t: Db, req: { params: unknown; body?: unknown }) {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const [row] = await t.select({ it: planItem, p: plan, sp: salesperson }).from(planItem).innerJoin(plan, eq(plan.id, planItem.planId))
      .innerJoin(salesperson, eq(salesperson.id, plan.salespersonId)).where(eq(planItem.id, id));
    if (!row) throw notFound("没有这张卡");
    const a = actorOf(req as never);
    if (!canDoOps(a, "plan.manage", row.sp.cityId)) throw deny("只有本城运营能排计划");
    await lockSp(t, row.sp.id);
    const now = new Date(), cur = mondayAt(now);
    const mon = new Date(`${row.p.weekMonday}T00:00:00+08:00`);
    if (mon < cur) throw new HttpError(409, "conflict", "往周的计划不能改");
    const w: Week = { monday: row.p.weekMonday, mon, current: mon.getTime() === cur.getTime(), from: mon.getTime() === cur.getTime() ? isoWeekday(now) - 1 : 0 };
    return { ...row, a, now, w };
  }

  // 跳过 / 移出：系统排的记一条跳过，本周不再推；手动加的直接移出。都能撤销
  app.post("/api/ops/plan/items/:id/remove", async (req) => tx(db, async (t) => {
    const { it, p, a, w } = await itemOpen(t, req);
    return removeItem(t, a, it, p, w, "运营移出");
  }));

  // 撤销跳过 / 移出 / 挤出：卡回到原来的位置
  app.post("/api/ops/plan/items/:id/restore", async (req) => tx(db, async (t) => {
    const { it, p, a } = await itemOpen(t, req);
    return restoreItem(t, a, it, p);
  }));

  // ↑↓：天内换顺序；到当天第一站 / 最后一站再按，挪到前一天末尾 / 后一天开头
  app.post("/api/ops/plan/items/:id/move", async (req) => tx(db, async (t) => {
    const { dir } = z.object({ dir: z.union([z.literal(1), z.literal(-1)]) }).parse(req.body);
    const { it, p, w } = await itemOpen(t, req);
    return moveItem(t, it, p, w, { dir });
  }));

  // 顺路重排：已打卡的不动；其余连成一条最短的线，按每天名额切段；没点位的放最后
  app.post("/api/ops/plan/route", async (req) => tx(db, async (t) => {
    const { w, sp, p } = await open(t, req, "body");
    await routePlan(t, sp.id, w, p!);
    return { ok: true };
  }));

  // 恢复优先级顺序：按泳道 ① → ⑤、手动在后，再按名额分天
  app.post("/api/ops/plan/unroute", async (req) => tx(db, async (t) => {
    const { w, sp, p } = await open(t, req, "body");
    const xs = await liveItems(t, p!.id, w);
    const rest = xs.filter((x) => x.doneDay == null).sort((a, b) => LANE_ORDER.indexOf(a.it.lane) - LANE_ORDER.indexOf(b.it.lane) || a.it.id - b.it.id);
    await relay(t, sp.id, w, xs.filter((x) => x.doneDay != null), rest);
    await t.update(plan).set({ routeSorted: false }).where(eq(plan.id, p!.id));
    return { ok: true };
  }));
};

/** 已打卡的留在打卡那天，其余按顺序从今天起依次填满每天的名额 */
async function relay(t: Db, spId: number, w: Week, done: Live[], rest: Live[]) {
  const q7 = await quotaOf(t, spId, w.monday);
  const all = done.concat(rest);
  // 手动加的卡留在选定的那天，重排不改天
  const ds = assignDays(all.map((x) => ({ day: x.doneDay ?? x.disp, fixed: x.doneDay != null || x.it.source === "手动" })), q7, w.from);
  const days = new Map(all.map((x, i) => [x.it.id, ds[i]!]));
  const order = [...all].map((x, i) => ({ x, d: ds[i]!, i })).sort((a, b) => a.d - b.d || a.i - b.i).map((y) => y.x.it.id);
  await rewrite(t, all.map((x) => x.it), order, days);
}

// ───── 运营和销售共用的改卡动作（销售可自己排计划）。调用方负责权限和 lockSp。
type Item = typeof planItem.$inferSelect;
type Plan = typeof plan.$inferSelect;
type Who = Pick<Actor, "userId" | "roleId">;

/** 跳过 / 移出：系统排的记一条跳过，本周不再推；手动加的直接移出。都能撤销 */
export async function removeItem(t: Db, a: Who, it: Item, p: Plan, w: Week, why: string) {
  if (DEAD.includes(it.status)) throw new HttpError(409, "conflict", "这张卡已经不在计划里");
  const xs = await liveItems(t, p.id, w);
  if (xs.find((x) => x.it.id === it.id)?.doneDay != null) throw new HttpError(409, "conflict", "已打卡的卡不能跳过");
  if (it.source === "手动") await t.update(planItem).set({ status: "失效", invalidReason: why }).where(eq(planItem.id, it.id));
  else {
    await t.update(planItem).set({ status: "跳过" }).where(eq(planItem.id, it.id));
    await t.insert(skip).values({ storeId: it.storeId, weekMonday: p.weekMonday, planItemId: it.id, operatorId: a.userId });
  }
  await audit(t, a, { table: "plan_item", rowId: it.id, action: "update", before: { status: it.status }, after: { status: it.source === "手动" ? "失效" : "跳过" }, note: why });
  return { ok: true, kind: it.source === "手动" ? "移出" : "跳过" };
}

/** 撤销跳过 / 移出 / 挤出：卡回到原来的位置 */
export async function restoreItem(t: Db, a: Who, it: Item, p: Plan) {
  if (!DEAD.includes(it.status) || LAPSED.includes(it.invalidReason ?? "")) throw new HttpError(409, "conflict", "这张卡不能恢复");
  const [dup] = await t.select({ id: planItem.id }).from(planItem)
    .where(and(eq(planItem.planId, p.id), eq(planItem.storeId, it.storeId), notInArray(planItem.status, DEAD)));
  if (dup) throw new HttpError(409, "conflict", "这家店已经在计划里");
  await t.update(planItem).set({ status: "待拜访", invalidReason: null }).where(eq(planItem.id, it.id));
  await t.delete(skip).where(eq(skip.planItemId, it.id));
  await audit(t, a, { table: "plan_item", rowId: it.id, action: "update", before: { status: it.status }, after: { status: "待拜访" } });
  return { ok: true };
}

/** 挪卡：dir=±1 天内换顺序，到当天头 / 尾再按就挪到前一天末尾 / 后一天开头；day=d 直接挪到那天最后 */
export async function moveItem(t: Db, it: Item, p: Plan, w: Week, to: { dir: 1 | -1 } | { day: number }) {
  const xs = await liveItems(t, p.id, w), me = xs.find((x) => x.it.id === it.id);
  if (!me) throw new HttpError(409, "conflict", "这张卡已经不在计划里");
  if (me.doneDay != null) throw new HttpError(409, "conflict", "已打卡的卡不能挪");
  const order = xs.map((x) => x.it.id), days = new Map<number, number>();
  const toDay = (nd: number, head: boolean) => {
    if (nd < w.from) throw new HttpError(409, "conflict", "今天以前的日子不能再排");
    if (nd > 6) throw new HttpError(409, "conflict", "已经是周日最后一站");
    order.splice(order.indexOf(me.it.id), 1);
    const ys = xs.filter((x) => x.disp === nd && x !== me);
    const at = head ? (ys.length ? order.indexOf(ys[0]!.it.id) : order.length) : (ys.length ? order.indexOf(ys[ys.length - 1]!.it.id) + 1 : order.length);
    // 那天还没有卡：插到后面第一张有卡的日子前面，顺序号才不会乱
    const later = xs.find((x) => x.disp > nd && x !== me);
    order.splice(ys.length ? at : later ? order.indexOf(later.it.id) : order.length, 0, me.it.id);
    days.set(me.it.id, nd);
  };
  if ("day" in to) {
    if (to.day === me.disp) return { ok: true, day: me.disp };
    toDay(to.day, false);
  } else {
    const day = xs.filter((x) => x.disp === me.disp), j = day.indexOf(me) + to.dir;
    if (j >= 0 && j < day.length) {
      const a = order.indexOf(me.it.id), b = order.indexOf(day[j]!.it.id);
      [order[a], order[b]] = [order[b]!, order[a]!];
      if (me.day !== me.disp) days.set(me.it.id, me.disp); // 顺延来的卡挪过就算排在这天
    } else toDay(me.disp + to.dir, to.dir > 0);
  }
  await rewrite(t, xs.map((x) => x.it), order, days);
  return { ok: true, day: days.get(me.it.id) ?? me.disp };
}

/** 顺路重排：已打卡的不动；其余连成一条最短的线，按每天名额切段；没点位的放最后 */
export async function routePlan(t: Db, spId: number, w: Week, p: Plan) {
  const xs = await liveItems(t, p.id, w);
  const ss = await t.select({ id: store.id, lng: store.lng, lat: store.lat }).from(store).where(inArray(store.id, xs.map((x) => x.it.storeId).concat(-1)));
  const pt = (x: Live) => ss.find((s) => s.id === x.it.storeId)!;
  const done = xs.filter((x) => x.doneDay != null), A = xs.filter((x) => x.doneDay == null && pt(x).lng != null), N = xs.filter((x) => x.doneDay == null && pt(x).lng == null);
  const o = routeOrder(A.map((x) => ({ lng: Number(pt(x).lng), lat: Number(pt(x).lat) })));
  await relay(t, spId, w, done, o.map((i) => A[i]!).concat(N));
  await t.update(plan).set({ routeSorted: true }).where(eq(plan.id, p.id));
}
