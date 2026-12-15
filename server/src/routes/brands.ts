import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { audit } from "../access/audit.ts";
import { canDoOps } from "../access/policy.ts";
import { actorOf, deny, HttpError, notFound } from "../app.ts";
import type { Db } from "../db/client.ts";
import { brandGroup, district, store, storeBrand } from "../db/schema/index.ts";
import { cityByCode } from "./geo.ts";

const tx = <T>(db: Db, f: (t: Db) => Promise<T>) => db.transaction((t) => f(t as unknown as Db));

/**
 * 品牌组：运营改名、调成员。人工调整记 source=manual；
 * 月度重采只给新出现的店归组，不动已有成员，所以人工调整不会被冲掉。
 */
export const brandRoutes = (db: Db) => async (app: FastifyInstance) => {
  async function groupOf(id: number) {
    const [g] = await db.select().from(brandGroup).where(eq(brandGroup.id, id));
    if (!g) throw notFound("没有这个品牌组");
    return g;
  }
  async function storeOf(code: string, cityId: number) {
    const [s] = await db.select().from(store).where(eq(store.code, code));
    if (!s || s.cityId !== cityId) throw notFound("这座城市没有这家门店");
    if (s.scale === "全国连锁") throw new HttpError(409, "chain", "全国连锁的店不归本地品牌组");
    return s;
  }

  // 所有有成员的品牌组，成员多的排前面
  app.get("/api/ops/brand-groups", async (req) => {
    const q = z.object({ city: z.string() }).parse(req.query);
    const c = await cityByCode(db, q.city);
    if (!canDoOps(actorOf(req), "brand.edit", c.id)) throw deny();
    const gs = await db.select().from(brandGroup).where(eq(brandGroup.cityId, c.id));
    const ms = await db.select({ g: storeBrand.brandGroupId, source: storeBrand.source, code: store.code, name: store.name, status: store.status, district: district.name })
      .from(storeBrand).innerJoin(store, eq(store.id, storeBrand.storeId)).leftJoin(district, eq(district.id, store.districtId))
      .where(and(eq(store.cityId, c.id), isNull(storeBrand.validTo))).orderBy(store.name);
    return gs.map((g) => ({ id: g.id, name: g.name, nameSource: g.nameSource, stores: ms.filter((m) => m.g === g.id).map(({ g: _g, ...m }) => m) }))
      .filter((g) => g.stores.length).sort((a, b) => b.stores.length - a.stores.length || a.name.localeCompare(b.name, "zh-CN"));
  });

  // 找店（加成员用）：按店名搜，带上它现在在哪个组
  app.get("/api/ops/brand-groups/stores", async (req) => {
    const q = z.object({ city: z.string(), q: z.string().min(1).max(30) }).parse(req.query);
    const c = await cityByCode(db, q.city);
    if (!canDoOps(actorOf(req), "brand.edit", c.id)) throw deny();
    const rows = await db.select({ code: store.code, name: store.name, address: store.address, district: district.name, group: brandGroup.name, groupId: brandGroup.id })
      .from(store).leftJoin(district, eq(district.id, store.districtId))
      .leftJoin(storeBrand, and(eq(storeBrand.storeId, store.id), isNull(storeBrand.validTo))).leftJoin(brandGroup, eq(brandGroup.id, storeBrand.brandGroupId))
      .where(and(eq(store.cityId, c.id), sql`${store.scale} <> '全国连锁'`, sql`${store.name} ilike ${"%" + q.q.replace(/[%_\\]/g, "\\$&") + "%"}`))
      .orderBy(store.name).limit(20);
    return rows;
  });

  // 新建品牌组（把几家店拆出来单独成组时用）
  app.post("/api/ops/brand-groups", async (req) => {
    const body = z.object({ city: z.string(), name: z.string().trim().min(1).max(30), stores: z.array(z.string()).max(50).default([]) }).parse(req.body);
    const a = actorOf(req);
    const c = await cityByCode(db, body.city);
    if (!canDoOps(a, "brand.edit", c.id)) throw deny();
    const ss = await Promise.all(body.stores.map((x) => storeOf(x, c.id)));
    return tx(db, async (t) => {
      const [g] = await t.insert(brandGroup).values({ cityId: c.id, name: body.name, nameSource: "manual", createdBy: a.userId }).returning();
      for (const s of ss) await moveStore(t, a, s.id, g!.id);
      await audit(t, a, { table: "brand_group", rowId: g!.id, action: "insert", after: { name: body.name, stores: body.stores } });
      return { id: g!.id };
    });
  });

  app.put("/api/ops/brand-groups/:id", async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const { name } = z.object({ name: z.string().trim().min(1).max(30) }).parse(req.body);
    const a = actorOf(req);
    const g = await groupOf(id);
    if (!canDoOps(a, "brand.edit", g.cityId)) throw deny();
    await tx(db, async (t) => {
      await t.update(brandGroup).set({ name, nameSource: "manual" }).where(eq(brandGroup.id, id));
      await audit(t, a, { table: "brand_group", rowId: id, action: "update", before: { name: g.name }, after: { name } });
    });
    return { ok: true };
  });

  // 把一家店调进这个组（原来在别的组就移过来）
  app.post("/api/ops/brand-groups/:id/members", async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const body = z.object({ store: z.string() }).parse(req.body);
    const a = actorOf(req);
    const g = await groupOf(id);
    if (!canDoOps(a, "brand.edit", g.cityId)) throw deny();
    const s = await storeOf(body.store, g.cityId);
    const [cur] = await db.select().from(storeBrand).where(and(eq(storeBrand.storeId, s.id), isNull(storeBrand.validTo)));
    if (cur?.brandGroupId === id) throw new HttpError(409, "already", "这家店已经在这个组里");
    await tx(db, (t) => moveStore(t, a, s.id, id));
    return { ok: true };
  });

  // 把一家店移出品牌组（不归任何组）
  app.delete("/api/ops/brand-groups/:id/members/:store", async (req) => {
    const p = z.object({ id: z.coerce.number().int(), store: z.string() }).parse(req.params);
    const a = actorOf(req);
    const g = await groupOf(p.id);
    if (!canDoOps(a, "brand.edit", g.cityId)) throw deny();
    const s = await storeOf(p.store, g.cityId);
    const [cur] = await db.select().from(storeBrand).where(and(eq(storeBrand.storeId, s.id), isNull(storeBrand.validTo), eq(storeBrand.brandGroupId, p.id)));
    if (!cur) throw new HttpError(409, "not_member", "这家店不在这个组里");
    await tx(db, async (t) => {
      await t.update(storeBrand).set({ validTo: new Date() }).where(eq(storeBrand.id, cur.id));
      await audit(t, a, { table: "store_brand", rowId: cur.id, action: "update", before: { group: p.id }, after: { group: null }, note: "移出品牌组" });
    });
    return { ok: true };
  });
};

async function moveStore(t: Db, a: { userId: number; roleId: number }, storeId: number, groupId: number) {
  const open = await t.select().from(storeBrand).where(and(eq(storeBrand.storeId, storeId), isNull(storeBrand.validTo)));
  if (open.length) await t.update(storeBrand).set({ validTo: new Date() }).where(inArray(storeBrand.id, open.map((x) => x.id)));
  const [row] = await t.insert(storeBrand).values({ storeId, brandGroupId: groupId, source: "manual", createdBy: a.userId }).returning();
  await audit(t, a, { table: "store_brand", rowId: row!.id, action: "insert", before: open[0] ? { group: open[0].brandGroupId } : null, after: { group: groupId } });
}
