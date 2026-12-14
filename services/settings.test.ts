// Integration: real Postgres (TEST_DATABASE_URL), recreated by tests/db-setup.ts
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const enabled = !!process.env.TEST_DATABASE_URL;

describe.skipIf(!enabled)("products", async () => {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { saveProduct, setPlans, setStockTotal } = await import("./settings");
  const { available } = await import("./catalog");

  it("adds a product with its stock in one go; a color and type may have several on sale, a variety each (12.12.2026)", async () => {
    await db.execute(sql`truncate users, seasons, products, stock_plans, stock_adjustments, orders, order_items cascade`);
    const [season] = await db
      .insert(s.seasons)
      .values({ name: "Тюльпаны 2027", ordersOpenFrom: "2026-10-20", peakDate: "2027-03-08", pickupFrom: "2027-03-01", pickupTo: "2027-03-08", status: "open", settings: DEFAULT_SETTINGS })
      .returning();
    const f = { name: "Жёлтый махровый", tulipType: "double" as const, color: "yellow" as const, varieties: "Cadenza", isActive: true, sortOrder: 1 };

    const r = await saveProduct(null, f);
    if (!r.ok) throw new Error(r.error);
    // an open season still takes a plan for a product that has none
    expect(await setPlans(season.id, new Map([[r.id, 537]]))).toEqual({ ok: true }); // stems, any number
    expect((await available(season.id)).get(r.id)).toBe(537);

    expect(await saveProduct(null, { ...f, name: "Жёлтый махровый Monte Carlo", varieties: "Monte Carlo" })).toMatchObject({ ok: true });
    expect(await saveProduct(r.id, { ...f, varieties: "Cadenza, Yellow Pomponette" })).toEqual({ ok: true, id: r.id });
    expect(await saveProduct(null, { ...f, tulipType: "classic", name: "Жёлтый классический" })).toMatchObject({ ok: true });
  });

  it("names a Склад group by color and type", async () => {
    const { lineLabel } = await import("./settings");
    expect([lineLabel("red", "classic"), lineLabel("yellow", "double"), lineLabel(null, null)]).toEqual(["Красные классические", "Жёлтые пионовидные", "Без цвета классические"]);
  });

  it("sets a product's season total in stems: the plan first, then one adjustment by the difference with a reason", async () => {
    const [season] = await db.select().from(s.seasons);
    const [p] = await db.select().from(s.products).where(sql`${s.products.name} = 'Жёлтый классический'`);
    const [user] = await db.insert(s.users).values({ name: "Татьяна", role: "owner", login: "t-stock", passwordHash: "x" }).returning();
    const free = async () => (await available(season.id)).get(p.id);

    expect(await setStockTotal(season.id, p.id, 400, "", user.id)).toEqual({ ok: true }); // no plan yet: no reason needed
    expect(await free()).toBe(400);
    expect(await setStockTotal(season.id, p.id, 500, "", user.id)).toMatchObject({ ok: false }); // a change needs a reason
    expect(await setStockTotal(season.id, p.id, 500, "пересчёт", user.id)).toEqual({ ok: true });
    expect(await setStockTotal(season.id, p.id, 463, "брак", user.id)).toEqual({ ok: true });
    expect(await setStockTotal(season.id, p.id, 463, "", user.id)).toEqual({ ok: true }); // same total: nothing to record
    expect(await free()).toBe(463);
    const adj = await db.select().from(s.stockAdjustments).where(sql`${s.stockAdjustments.productId} = ${p.id}`);
    expect(adj.map((a) => a.deltaStems).sort()).toEqual([-37, 100].sort());
  });
});
