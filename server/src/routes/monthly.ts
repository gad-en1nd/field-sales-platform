import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { and, desc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { audit } from "../access/audit.ts";
import { canDoOps } from "../access/policy.ts";
import { actorOf, deny, HttpError, notFound } from "../app.ts";
import type { Db } from "../db/client.ts";
import { change, city, customer, customerMonth, customerStore, district, ledgerPeriod, monthUpdate, salesperson, store, storePoi, storeReport } from "../db/schema/index.ts";
import { assertLedgerCity, importCityLedger, LEDGER_CITY_ERROR } from "../import/ledger.ts";
import { dataPath } from "../import/util.ts";
import { monthOfFile, readLedger } from "../ledger/read.ts";
import { AmapClient, AmapStop, collect, type Fetcher, searchShop } from "../monthly/amap.ts";
import { applyCompare, decide, insertStore, matchNewCustomers, setStep, type Steps, unclassify, undo } from "../monthly/run.ts";
import { type AmapPoi, bizOf } from "../domain/storeRules.ts";
import { LEDGER_FILE_LIMIT } from "../ledger/workbook-limit.ts";
import { maskPhoneFields } from "../domain/store-phone.ts";
import { mediaEnvironment } from "../media/store.ts";
import { cityByCode } from "./geo.ts";

const tx = <T>(db: Db, f: (t: Db) => Promise<T>) => db.transaction((t) => f(t as unknown as Db));
/** 北京时间的本月 */
const thisMonth = (now = new Date()) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(now).slice(0, 7);
const PLACE: Record<string, string> = { SL: "demo" };
/** 测试里换成假的高德 */
let fetcher: Fetcher | undefined, cacheRoot: string | undefined;
/** 测试用：假的高德和单独的缓存目录（不能写进真的 data/raw） */
export const setAmapFetcher = (f: Fetcher | undefined, root?: string) => { fetcher = f; cacheRoot = root; };
const running = new Set<number>();
/** 对账单导入后是否在后台自动重采门店：MONTHLY_AUTO_COLLECT=0 关掉；跑测试时默认关（=1 才开，配假高德用） */
const autoCollect = () => process.env.MONTHLY_AUTO_COLLECT ? process.env.MONTHLY_AUTO_COLLECT !== "0" : !process.env.VITEST;
/** 测试用：等后台采集跑完 */
export const collectJobs = new Map<number, Promise<void>>();

const STEP_ERROR: Record<string, string> = {
  collect: "门店采集中断，请稍后重试", compare: "门店比对失败，请稍后重试",
  ledger: "对账单导入失败，请核对工作簿后重试", match: "新客户匹配失败，请稍后重试",
  tags: "账本标签更新失败，请稍后重试",
};
function logFailure(req: FastifyRequest, stage: string, e: unknown) {
  // Drizzle 错误的 message、cause 和参数可能包含原始业务数据。
  const cause = e instanceof Error && e.cause instanceof Error ? e.cause : e;
  const rawCode = (cause as { code?: unknown } | null)?.code;
  const code = typeof rawCode === "string" && /^[A-Z0-9_]{3,24}$/.test(rawCode) ? rawCode : undefined;
  const heading = e instanceof Error ? `${e.name}${e.message ? `: ${e.message}` : ""}` : "";
  const stack = e instanceof Error && e.stack?.startsWith(heading)
    ? e.stack.slice(heading.length).match(/^    at [^\n]{1,350}$/gm)?.slice(0, 10)
    : undefined;
  console.error({ requestId: req.id, stage, code, stack });
}

function stepView(value: unknown) {
  return Object.fromEntries(Object.entries((value ?? {}) as Steps).map(([key, step]) => {
    const { error, stop, ...rest } = step;
    const hint = STEP_ERROR[key] ?? "月度更新失败，请稍后重试";
    return [key, { ...rest, ...(error ? { error: hint } : {}), ...(stop ? { stop: hint } : {}) }];
  }));
}

function rejectStep(req: FastifyRequest, reply: FastifyReply, message: string, status = 400, error = "bad_request") {
  return reply.status(status).send({ error, message, requestId: req.id });
}

/**
 * 月度更新：运营只上传对账单；门店重采、比对在导入后由后台自动跑，门店库变化全部自动生效。
 * 新客户能对上门店的自动通过，对不上的进人工处理：高德搜一家入库并通过，或放入未归类。
 */
export const monthlyRoutes = (db: Db) => async (app: FastifyInstance) => {
  app.setErrorHandler((e, req, reply) => {
    if (e instanceof HttpError) return rejectStep(req, reply, e.message, e.status, e.code);
    if (e instanceof z.ZodError) throw e;
    if ((e as { statusCode?: number } | null)?.statusCode === 413) return rejectStep(req, reply, "上传内容超过大小上限", 413, "too_large");
    logFailure(req, "monthly", e);
    return rejectStep(req, reply, "月度更新失败，请稍后重试", 500, "server_error");
  });

  async function cityFor(req: { query?: unknown; body?: unknown }, src: "query" | "body", action: "monthly.confirm" | "ledger.import" = "monthly.confirm") {
    const q = z.object({ city: z.string() }).parse(src === "query" ? req.query : req.body);
    const c = await cityByCode(db, q.city);
    const a = actorOf(req as never);
    if (!canDoOps(a, action, c.id)) throw deny("只有本城运营能做月度更新");
    return { c, a };
  }
  async function current(cityId: number, create = false) {
    const month = thisMonth();
    let [mu] = await db.select().from(monthUpdate).where(and(eq(monthUpdate.cityId, cityId), eq(monthUpdate.month, month)));
    if (!mu && create) [mu] = await db.insert(monthUpdate).values({ cityId, month }).onConflictDoNothing().returning();
    if (!mu && create) [mu] = await db.select().from(monthUpdate).where(and(eq(monthUpdate.cityId, cityId), eq(monthUpdate.month, month)));
    return mu ?? null;
  }

  app.get("/api/ops/month-update", async (req) => {
    const { c } = await cityFor(req, "query");
    const q = z.object({ month: z.string().optional() }).parse(req.query);
    const all = await db.select({ id: monthUpdate.id, month: monthUpdate.month }).from(monthUpdate).where(eq(monthUpdate.cityId, c.id)).orderBy(desc(monthUpdate.month));
    const pick = q.month ? all.find((m) => m.month === q.month) : all.find((m) => m.month === thisMonth());
    const [mu] = pick ? await db.select().from(monthUpdate).where(eq(monthUpdate.id, pick.id)) : [];
    const [lp] = await db.select().from(ledgerPeriod).where(eq(ledgerPeriod.cityId, c.id));
    const rows = mu ? await db.select({ ch: change, s: store, dn: district.name, cu: customer.canonicalName, cd: customer.shipDistrict, cc: customer.shipCity }).from(change)
      .leftJoin(store, and(eq(store.id, change.storeId), eq(store.cityId, c.id))).leftJoin(district, eq(district.id, store.districtId)).leftJoin(customer, and(eq(customer.id, change.customerId), eq(customer.cityId, c.id)))
      .where(eq(change.monthUpdateId, mu.id)).orderBy(change.id) : [];
    const row = (x: (typeof rows)[number]) => ({
      id: x.ch.id, kind: x.ch.kind, status: x.ch.confirmStatus, before: maskPhoneFields(x.ch.before), after: maskPhoneFields(x.ch.after), confirmedAt: x.ch.confirmedAt,
      store: x.s ? { code: x.s.code, name: x.s.name, district: x.dn, status: x.s.status, lng: x.s.lng, lat: x.s.lat } : null, customer: x.cu,
      customerDistrict: x.cd, customerCity: x.cc, lastAmt: x.ch.customerId ? lastAmt.get(x.ch.customerId) ?? 0 : null,
    });
    // 新客户在账本最后一个月的采购额（人工处理时看轻重）
    const custIds = rows.filter((x) => x.ch.customerId).map((x) => x.ch.customerId!);
    const endMonth = lp?.periodEnd?.slice(0, 7);
    const lastAmt = new Map(custIds.length && endMonth ? (await db.select({ c: customerMonth.customerId, v: sql<number>`(${customerMonth.milkAmt} + ${customerMonth.coffeeAmt} + ${customerMonth.auxAmt} + ${customerMonth.otherAmt})::float` })
      .from(customerMonth).where(and(eq(customerMonth.month, endMonth), inArray(customerMonth.customerId, custIds)))).map((x) => [x.c, Math.round(x.v)]) : []);
    // 老客户照旧：此前已对上、门店还在的终端客户
    const [old] = await db.select({ n: sql<number>`count(distinct ${customerStore.customerId})::int` }).from(customerStore)
      .innerJoin(store, eq(store.id, customerStore.storeId)).innerJoin(customer, eq(customer.id, customerStore.customerId))
      .where(and(isNull(customerStore.validTo), eq(customer.cityId, c.id), inArray(store.status, ["在营", "疑似关店"]), sql`${customerStore.judgedAt} < ${mu?.createdAt ?? new Date()}`));
    const counts: Record<string, { n: number; pending: number }> = {};
    for (const x of rows) { const k = (counts[x.ch.kind] ??= { n: 0, pending: 0 }); k.n++; if (x.ch.confirmStatus === "待确认") k.pending++; }
    // 销售上报新店、销售报关店：不挂在某个月下，一直列到处理完
    const reps = await db.select({ r: storeReport, s: store, sp: salesperson.name, dn: district.name }).from(storeReport)
      .innerJoin(store, eq(store.id, storeReport.storeId)).innerJoin(salesperson, eq(salesperson.id, storeReport.reporterSpId)).leftJoin(district, eq(district.id, store.districtId))
      .where(and(eq(store.cityId, c.id), isNull(storeReport.result))).orderBy(storeReport.reportedAt);
    const closed = await db.select({ s: store, dn: district.name }).from(store).leftJoin(district, eq(district.id, store.districtId))
      .where(and(eq(store.cityId, c.id), eq(store.status, "下线"), eq(store.offlineReason, "销售报关店"), gte(store.offlineAt, new Date(Date.now() - 45 * 86400_000))));
    // 最近处理过的新店上报，今日待办里留记录
    const reviewedReps = await db.select({ r: storeReport, s: store, sp: salesperson.name }).from(storeReport)
      .innerJoin(store, eq(store.id, storeReport.storeId)).innerJoin(salesperson, eq(salesperson.id, storeReport.reporterSpId))
      .where(and(eq(store.cityId, c.id), isNotNull(storeReport.result))).orderBy(desc(storeReport.reviewedAt)).limit(10);
    return {
      month: thisMonth(), months: all.map((m) => m.month), ledgerEnd: lp?.periodEnd ?? null,
      update: mu ? { id: mu.id, month: mu.month, steps: stepView(mu.steps), amapCalls: mu.amapCalls, running: running.has(mu.id) } : null, oldCustomers: old?.n ?? 0,
      counts, pending: rows.filter((x) => x.ch.confirmStatus === "待确认").map(row),
      done: rows.filter((x) => x.ch.confirmStatus !== "待确认").map(row),
      reports: reps.map((x) => ({ code: x.r.code, at: x.r.reportedAt, note: x.r.note, salesperson: x.sp,
        store: { code: x.s.code, name: x.s.name, bizType: x.s.bizType, district: x.dn, lng: x.s.lng, lat: x.s.lat, address: x.s.address } })),
      closed: closed.map((x) => ({ code: x.s.code, name: x.s.name, district: x.dn, at: x.s.offlineAt })),
      reportsDone: reviewedReps.map((x) => ({ code: x.r.code, name: x.s.name, salesperson: x.sp, result: x.r.result, at: x.r.reviewedAt,
        reason: x.r.result === "驳回" && x.r.note && !x.r.note.startsWith("当前定位") ? x.r.note : null })),
    };
  });

  // 开始本月的更新
  app.post("/api/ops/month-update", async (req) => {
    const { c, a } = await cityFor(req, "body");
    const mu = await current(c.id, true);
    await audit(db, a, { table: "month_update", rowId: mu!.id, action: "insert", after: mu });
    return { id: mu!.id, month: mu!.month };
  });

  const placeOf = (code: string) => PLACE[code] ?? code.toLowerCase();
  const amapFor = (cityCode: string, month: string, budget: number, sub = "") =>
    new AmapClient(`${cacheRoot ? `${cacheRoot}/${placeOf(cityCode)}/${month}` : dataPath("raw", placeOf(cityCode), month)}${sub}`, budget, fetcher);

  /**
   * 第 3、4 步：后台重采门店并比对（导入对账单后自动开始，运营端不再有按钮）。
   * 采完比对、全部自动生效，再把还没对上的新客户重新自动匹配一遍。返回后台任务
   */
  async function startCollect(req: FastifyRequest, c: { id: number; code: string }, mu: { id: number; month: string }, budget: number) {
    if (running.has(mu.id)) throw new HttpError(409, "conflict", "正在采集，等它跑完");
    const ds = await db.select({ adcode: district.adcode, boundary: district.boundary }).from(district).where(eq(district.cityId, c.id)).orderBy(district.adcode);
    const cl = amapFor(c.code, mu.month, budget);
    running.add(mu.id);
    const job = (async () => {
      await setStep(db, mu.id, "collect", { status: "采集中", progress: 0, total: ds.length * 2 });
      let res: Awaited<ReturnType<typeof collect>> | null = null, stop = STEP_ERROR.collect!;
      let prog: Promise<unknown> = Promise.resolve(); // 进度写入排队，免得晚到的进度盖掉“已完成”
      try {
        res = await collect(cl, ds, (n, total) => { prog = prog.then(() => setStep(db, mu.id, "collect", { status: "采集中", progress: n, total, calls: cl.calls, hits: cl.hits })); });
      } catch (e) { logFailure(req, "collect", e); if (e instanceof AmapStop) stop = `门店采集中断：${e.publicMessage}`; }
      await prog.catch((e) => logFailure(req, "collect_progress", e));
      await db.update(monthUpdate).set({ amapCalls: sql`${monthUpdate.amapCalls} + ${cl.calls}` }).where(eq(monthUpdate.id, mu.id));
      if (!res) { await setStep(db, mu.id, "collect", { status: "中断", stop, requestId: req.id, calls: cl.calls, hits: cl.hits }); return; }
      await setStep(db, mu.id, "collect", { status: "已完成", pois: res.pois.length, calls: cl.calls, hits: cl.hits });
      try {
        const counts = await tx(db, (t) => applyCompare(t, mu.id, c.id, mu.month, res.pois, res.kwIds, true));
        await setStep(db, mu.id, "compare", { status: "已完成", counts });
        await setStep(db, mu.id, "plan", { status: "已完成", note: "下线门店的卡已失效；新店从下一份草稿起排" });
      } catch (e) {
        logFailure(req, "compare", e);
        await setStep(db, mu.id, "compare", { status: "出错", error: STEP_ERROR.compare, requestId: req.id });
        return;
      }
      try {
        const m = await tx(db, (t) => matchNewCustomers(t, mu.id, c.id));
        await setStep(db, mu.id, "match", { status: m.manual ? "待确认" : "已完成", auto: m.位置 + m.模糊, manual: m.manual, after: "collect" });
      } catch (e) { logFailure(req, "match", e); }
    })().catch(async (e) => {
      logFailure(req, "collect_steps", e);
      await setStep(db, mu.id, "collect", { status: "出错", error: STEP_ERROR.collect, requestId: req.id })
        .catch((err) => logFailure(req, "collect_step_status", err));
    }).finally(() => { running.delete(mu.id); collectJobs.delete(mu.id); });
    collectJobs.set(mu.id, job);
    return job;
  }

  // 后台用（总部 / 测试）：手动重采。运营端不再有入口；wait=true 时等跑完
  app.post("/api/ops/month-update/collect", async (req) => {
    const { c, a } = await cityFor(req, "body");
    const b = z.object({ budget: z.number().int().min(1).max(15000).default(3000), wait: z.boolean().optional() }).parse(req.body);
    const mu = await current(c.id, true);
    const job = await startCollect(req, c, mu!, b.budget);
    await audit(db, a, { table: "month_update", rowId: mu!.id, action: "update", note: `开始采集，预算 ${b.budget} 次` });
    if (b.wait) await job;
    const [now] = await db.select().from(monthUpdate).where(eq(monthUpdate.id, mu!.id));
    return { steps: stepView(now!.steps), amapCalls: now!.amapCalls };
  });

  // 第 1、2、5 步：上传上月对账单 → 清洗导入 → 找出新客户（待确认）→ 重算账本标签和信号
  const jsonLimit = Math.ceil(LEDGER_FILE_LIMIT / 3) * 4 + 4096;
  app.post("/api/ops/month-update/ledger", { bodyLimit: jsonLimit }, async (req, reply) => {
    const { c, a } = await cityFor(req, "body", "ledger.import");
    const b = z.object({ fileName: z.string().min(1).max(255), base64: z.string().min(1) }).parse(req.body);
    const name = basename(b.fileName);
    if (!/\.xlsx$/i.test(name)) return rejectStep(req, reply, "要上传 Excel 对账单（.xlsx）");
    try { monthOfFile(name); } catch { return rejectStep(req, reply, "文件名里要有有效月份，如“2025年10月_示例账单.xlsx”"); }
    const bytes = Buffer.from(b.base64, "base64");
    if (bytes.length > LEDGER_FILE_LIMIT) return rejectStep(req, reply, "对账单不能超过 10 MiB", 413, "too_large");
    let workbook;
    try {
      workbook = readLedger(bytes, name, true);
    } catch (e) {
      logFailure(req, "ledger_parse", e);
      return rejectStep(req, reply, STEP_ERROR.ledger!);
    }
    try { assertLedgerCity(workbook, c); } catch { return rejectStep(req, reply, LEDGER_CITY_ERROR); }
    const dir = join(process.env.LEDGER_UPLOAD_DIR ?? dataPath("uploads", "ledger"), mediaEnvironment(), c.code);
    const path = join(dir, `${Date.now()}-${randomUUID()}.xlsx`);
    let mu: Awaited<ReturnType<typeof current>> = null, stage = "ledger", imported = false, saved = false;
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      saved = true;
      mu = await current(c.id, true);
      await setStep(db, mu!.id, stage, { status: "导入中", file: name });
      const summary = await importCityLedger(db, workbook, a.userId, c);
      imported = true;
      await setStep(db, mu!.id, stage, { status: "已完成", file: name, rows: summary.rows, months: summary.months, newCustomers: summary.newCustomers });
      stage = "match";
      const m = await tx(db, (t) => matchNewCustomers(t, mu!.id, c.id));
      await setStep(db, mu!.id, stage, { status: m.manual ? "待确认" : "已完成", auto: m.位置 + m.模糊, manual: m.manual });
      stage = "tags";
      await setStep(db, mu!.id, stage, { status: "已完成", signals: summary.signals });
      await audit(db, a, { table: "month_update", rowId: mu!.id, action: "update", note: "导入对账单" });
      // 后台自动重采门店：本月还没采完、也没在跑时开始；失败不影响这次导入
      const col = ((mu!.steps ?? {}) as Steps).collect;
      if (autoCollect() && !running.has(mu!.id) && col?.status !== "已完成") {
        void startCollect(req, c, mu!, 3000).catch((e) => logFailure(req, "auto_collect", e));
      }
      return { ok: true, rows: summary.rows, months: summary.months, newCustomers: m.manual, autoMatched: m.位置 + m.模糊 };
    } catch (e) {
      logFailure(req, stage, e);
      if (!imported && saved) await rm(path, { force: true }).catch((err) => logFailure(req, "ledger_cleanup", err));
      const hint = STEP_ERROR[stage]!;
      if (mu) await setStep(db, mu.id, stage, { status: "出错", error: hint, requestId: req.id })
        .catch((err) => logFailure(req, "ledger_step_status", err));
      return rejectStep(req, reply, e instanceof Error && e.message === LEDGER_CITY_ERROR ? LEDGER_CITY_ERROR : hint);
    }
  });

  /** 取一条变更并校验权限 */
  async function changeOf(req: { params: unknown }) {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const [row] = await db.select({ ch: change, mu: monthUpdate }).from(change).innerJoin(monthUpdate, eq(monthUpdate.id, change.monthUpdateId)).where(eq(change.id, id));
    if (!row) throw notFound("没有这条变更");
    const a = actorOf(req as never);
    if (!canDoOps(a, "monthly.confirm", row.mu.cityId)) throw deny();
    return { ...row, a };
  }
  async function guard(req: FastifyRequest, reply: FastifyReply, f: () => Promise<void>, hint: string) {
    try { await f(); return { ok: true }; }
    catch (e) {
      if (e instanceof HttpError) return rejectStep(req, reply, e.message, e.status, e.code);
      logFailure(req, "change", e);
      return rejectStep(req, reply, hint, 409, "conflict");
    }
  }

  app.post("/api/ops/changes/:id/confirm", async (req, reply) => {
    const { ch, a } = await changeOf(req);
    if (ch.confirmStatus !== "待确认") return rejectStep(req, reply, "这条已经处理过", 409, "conflict");
    const b = z.object({ store: z.string().optional(), verdict: z.string().optional() }).parse(req.body ?? {});
    return guard(req, reply, () => tx(db, async (t) => {
      await decide(t, ch, true, a, b);
      await audit(t, a, { table: "change", rowId: ch.id, action: "update", before: { status: ch.confirmStatus }, after: { status: "已确认", ...b } });
    }), "确认变更失败，请稍后重试");
  });
  app.post("/api/ops/changes/:id/reject", async (req, reply) => {
    const { ch, a } = await changeOf(req);
    if (ch.confirmStatus !== "待确认") return rejectStep(req, reply, "这条已经处理过", 409, "conflict");
    return guard(req, reply, () => tx(db, async (t) => {
      await decide(t, ch, false, a, {});
      await audit(t, a, { table: "change", rowId: ch.id, action: "update", before: { status: ch.confirmStatus }, after: { status: "已驳回" } });
    }), "驳回变更失败，请稍后重试");
  });
  app.post("/api/ops/changes/:id/undo", async (req, reply) => {
    const { ch, a } = await changeOf(req);
    return guard(req, reply, () => tx(db, async (t) => {
      await undo(t, ch);
      await audit(t, a, { table: "change", rowId: ch.id, action: "update", before: { status: ch.confirmStatus }, note: "撤销" });
    }), "撤销变更失败，请稍后重试");
  });

  /**
   * 运营填的搜索区域 → 高德的 region。高德只认城市名或 adcode：本城区县换成 adcode；
   * “邻川市新河区”这类外地写法按城市搜、同区县排前；只写一个城市名就整座城搜
   */
  function resolveRegion(c: { name: string; adcode: string }, ds: { name: string; adcode: string }[], text: string) {
    const t = text.replace(/\s+/g, "").replace(/^[^市州]+?省/, "");
    const rest = t.startsWith(`${c.name}市`) ? t.slice(c.name.length + 1) : t.startsWith(c.name) ? t.slice(c.name.length) : null;
    if (rest === "") return { region: c.adcode, sortDistrict: null };
    const d = ds.find((x) => x.name === (rest ?? t));
    if (d) return { region: d.adcode, sortDistrict: null };
    if (rest !== null) return { region: c.adcode, sortDistrict: rest };
    const m = t.match(/^(.+?(?:自治州|地区|盟|州|市))(.+)$/);
    return m ? { region: m[1]!, sortDistrict: m[2]! } : { region: t, sortDistrict: null };
  }
  /** 人工处理的新客户：取条目、城市、搜索范围（运营没填就按收货城市和区县） */
  async function manualOf(req: FastifyRequest, regionText?: string) {
    const row = await changeOf(req);
    if (row.ch.kind !== "新客户") throw new HttpError(400, "bad_request", "只有新客户能这样处理");
    const [c] = await db.select().from(city).where(eq(city.id, row.mu.cityId));
    const [cu] = await db.select().from(customer).where(eq(customer.id, row.ch.customerId ?? -1));
    const ds = await db.select({ name: district.name, adcode: district.adcode }).from(district).where(eq(district.cityId, c!.id));
    const local = !cu?.shipCity || cu.shipCity.replace(/市$/, "") === c!.name;
    const sd = cu?.shipDistrict && cu.shipDistrict !== cu.shipCity ? cu.shipDistrict : "";
    const text = regionText || (local ? `${c!.name}市${ds.some((x) => x.name === sd) ? sd : ""}` : `${cu!.shipCity}${sd}`);
    return { ...row, c: c!, regionText: text, ...resolveRegion(c!, ds, text) };
  }
  const regionIn = (b: unknown) => z.object({ region: z.string().trim().max(30).optional() }).parse(b ?? {}).region || undefined;
  const keyword = (b: unknown) => z.object({ keyword: z.string().trim().min(1).max(40) }).parse(b ?? {}).keyword;
  const poiView = async (pois: AmapPoi[], cityId: number) => {
    const localAd = new Set((await db.select({ ad: district.adcode }).from(district).where(eq(district.cityId, cityId))).map((x) => x.ad));
    const ids = pois.map((p) => p.id).concat("-");
    const inLib = new Map((await db.select({ poi: storePoi.poiId, code: store.code, name: store.name }).from(storePoi).innerJoin(store, eq(store.id, storePoi.storeId))
      .where(and(inArray(storePoi.poiId, ids), isNull(storePoi.validTo)))).map((x) => [x.poi, x]));
    return pois.map((p) => ({ id: p.id, name: p.name, address: typeof p.address === "string" ? p.address : "", district: p.adname ?? null, location: p.location,
      outside: !localAd.has(String(p.adcode ?? "")) ? (p.cityname || "外地") : null,
      store: inLib.get(p.id) ? { code: inLib.get(p.id)!.code, name: inLib.get(p.id)!.name } : null }));
  };

  // 人工处理 ①：高德搜一家店。每次 1 次高德调用，记进本月用量；同月同关键字走缓存
  app.post("/api/ops/changes/:id/amap", async (req, reply) => {
    const { ch, mu, c, region, sortDistrict, regionText } = await manualOf(req, regionIn(req.body));
    if (ch.confirmStatus !== "待确认") return rejectStep(req, reply, "这条已经处理过", 409, "conflict");
    const kw = keyword(req.body);
    const cl = amapFor(c.code, mu.month, 5, "/search");
    let pois: AmapPoi[];
    try { pois = await searchShop(cl, kw, region); }
    catch (e) {
      logFailure(req, "amap_search", e);
      return rejectStep(req, reply, e instanceof AmapStop ? `高德搜索失败：${e.publicMessage}` : "高德搜索失败，请稍后重试", 502, "upstream");
    }
    finally { if (cl.calls) await db.update(monthUpdate).set({ amapCalls: sql`${monthUpdate.amapCalls} + ${cl.calls}` }).where(eq(monthUpdate.id, mu.id)); }
    if (sortDistrict) pois = [...pois].sort((x, y) => Number(y.adname === sortDistrict) - Number(x.adname === sortDistrict));
    return { keyword: kw, region: regionText, calls: cl.calls, pois: await poiView(pois, c.id) };
  });
  // 人工处理 ①：选定高德的一家。库里没有就入门店库（来源高德），客户对上这家店，直接通过
  app.post("/api/ops/changes/:id/amap-confirm", async (req, reply) => {
    const { ch, mu, c, region, a } = await manualOf(req, regionIn(req.body));
    if (ch.confirmStatus !== "待确认") return rejectStep(req, reply, "这条已经处理过", 409, "conflict");
    const b = z.object({ keyword: z.string().trim().min(1).max(40), poi: z.string().min(1).max(40), region: z.string().optional() }).parse(req.body ?? {});
    const cl = amapFor(c.code, mu.month, 0, "/search"); // 只读缓存：确认的必须是刚搜出来的
    let poi: AmapPoi | undefined;
    try { poi = (await searchShop(cl, b.keyword, region)).find((p) => p.id === b.poi); } catch { poi = undefined; }
    if (!poi) return rejectStep(req, reply, "没找到这条搜索结果，请重新搜索", 409, "conflict");
    return guard(req, reply, () => tx(db, async (t) => {
      const [hit] = await t.select({ code: store.code, status: store.status }).from(storePoi).innerJoin(store, eq(store.id, storePoi.storeId))
        .where(and(eq(storePoi.poiId, poi.id), isNull(storePoi.validTo)));
      let code = hit && ["在营", "疑似关店"].includes(hit.status) ? hit.code : null, created = false, outside: string | null = null;
      if (!code) {
        const [pd] = await t.select({ id: district.id }).from(district).where(and(eq(district.cityId, c.id), eq(district.adcode, String(poi.adcode ?? ""))));
        outside = pd ? null : poi.cityname || "外地"; // 高德这家不在本城区县里 = 外地店
        const n = await insertStore(t, c.id, c.code, poi, bizOf(poi, new Set()) ?? "coffee", mu.month, outside);
        await t.insert(change).values({ monthUpdateId: mu.id, kind: "新店", storeId: n.id, after: { name: n.name, from: "人工高德匹配", ...(outside ? { outsideCity: outside } : {}) } });
        code = n.code; created = true;
      }
      await decide(t, ch, true, a, { store: code });
      const [now] = await t.select({ after: change.after }).from(change).where(eq(change.id, ch.id));
      await t.update(change).set({ after: { ...(now!.after as object), via: "高德", created, poi: { id: poi.id, name: poi.name }, ...(outside ? { outsideCity: outside } : {}) } }).where(eq(change.id, ch.id));
      await audit(t, a, { table: "change", rowId: ch.id, action: "update", before: { status: ch.confirmStatus }, after: { status: "已确认", store: code, via: "高德", created } });
    }), "确认失败，请稍后重试");
  });
  // 人工处理 ②：放入未归类
  app.post("/api/ops/changes/:id/unclassify", async (req, reply) => {
    const { ch, a } = await changeOf(req);
    if (ch.kind !== "新客户" || ch.confirmStatus !== "待确认") return rejectStep(req, reply, "这条已经处理过", 409, "conflict");
    return guard(req, reply, () => tx(db, async (t) => {
      await unclassify(t, ch, a);
      await audit(t, a, { table: "change", rowId: ch.id, action: "update", before: { status: ch.confirmStatus }, after: { status: "已驳回", unclassified: true } });
    }), "放入未归类失败，请稍后重试");
  });

  // 销售上报新店审核：通过就入库（按所在区县归给负责销售）；驳回就不入库，打卡记录保留
  app.post("/api/ops/store-reports/:code/:act", async (req) => {
    const p = z.object({ code: z.string(), act: z.enum(["approve", "reject"]) }).parse(req.params);
    const b = z.object({ note: z.string().max(200).optional() }).parse(req.body ?? {});
    const [r] = await db.select({ r: storeReport, s: store }).from(storeReport).innerJoin(store, eq(store.id, storeReport.storeId)).where(eq(storeReport.code, p.code));
    if (!r) throw notFound("没有这条上报");
    const a = actorOf(req);
    if (!canDoOps(a, "monthly.confirm", r.s.cityId)) throw deny();
    if (r.r.result) throw new HttpError(409, "conflict", "这条上报已经审过");
    const ok = p.act === "approve";
    await tx(db, async (t) => {
      await t.update(storeReport).set({ result: ok ? "通过" : "驳回", reviewerId: a.userId, reviewedAt: new Date(), note: b.note?.trim() || r.r.note }).where(eq(storeReport.id, r.r.id));
      await t.update(store).set({ status: ok ? "在营" : "驳回" }).where(eq(store.id, r.s.id));
      await audit(t, a, { table: "store_report", rowId: r.r.id, action: "update", after: { result: ok ? "通过" : "驳回" } });
    });
    return { ok: true };
  });

  // 撤销销售报关店：门店回到在营
  app.post("/api/ops/stores/:code/reopen", async (req) => {
    const { code } = z.object({ code: z.string() }).parse(req.params);
    const [s] = await db.select().from(store).where(eq(store.code, code));
    if (!s) throw notFound("没有这家门店");
    const a = actorOf(req);
    if (!canDoOps(a, "monthly.confirm", s.cityId)) throw deny();
    if (s.status !== "下线" || s.offlineReason !== "销售报关店") throw new HttpError(409, "conflict", "这家店不是销售报的关店");
    await db.update(store).set({ status: "在营", offlineReason: null, offlineAt: null }).where(eq(store.id, s.id));
    await audit(db, a, { table: "store", rowId: s.id, action: "update", before: { status: s.status }, after: { status: "在营" }, note: "撤销报关店" });
    return { ok: true };
  });
};
