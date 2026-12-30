// Integration: real Postgres (TEST_DATABASE_URL), recreated by tests/db-setup.ts
import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeProvider } from "@/integrations/messaging";
import { addDays, almatyDay } from "@/lib/format";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { describeEvent } from "@/lib/events";
import { readXlsx } from "@/lib/xlsx";

const enabled = !!process.env.TEST_DATABASE_URL;

describe.skipIf(!enabled)("orders service", async () => {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const o = await import("./orders");
  const { sendMessage, whatsappConversation } = await import("./messages");
  const { available, stockXlsx } = await import("./catalog");

  let actor: { id: string; role: "owner" };
  let seasonId: string;
  let red: string;
  let pink: string;
  let white: string;

  const base = {
    phone: "+77770000001",
    name: "Айгуль",
    company: "Цветы на Абая",
    pct: 40,
    pickupDate: null,
    pickupTime: null,
    pickupMethod: "self_pickup" as const,
    storage: false,
    commentClient: "",
    commentInternal: "",
    channel: "whatsapp" as const,
  };

  beforeEach(async () => {
    await db.execute(
      sql`truncate users, clients, seasons, products, price_rules, stock_plans, stock_adjustments, orders, order_items, payments, order_events, conversations, messages cascade`,
    );
    const [u] = await db.insert(s.users).values({ name: "Татьяна", role: "owner", login: "t", passwordHash: "x" }).returning();
    actor = { id: u.id, role: "owner" };
    const [season] = await db
      .insert(s.seasons)
      .values({
        name: "Тюльпаны 2027",
        ordersOpenFrom: "2026-01-01",
        peakDate: "2027-03-08",
        pickupFrom: "2027-03-01",
        pickupTo: "2027-03-08",
        status: "open",
        settings: { ...DEFAULT_SETTINGS, full_prepay_discount_pct: 10, min_order_stems: 120, peak_hours_from: "2027-03-05" }, // the discount on, to test it
      })
      .returning();
    seasonId = season.id;
    const ps = await db
      .insert(s.products)
      .values([
        { name: "Красный классический", tulipType: "classic", color: "red" },
        { name: "Розовый классический", tulipType: "classic", color: "pink" },
        { name: "Белый махровый", tulipType: "double", color: "white" },
      ])
      .returning();
    [red, pink, white] = ps.map((p) => p.id);
    await db.insert(s.stockPlans).values([
      { seasonId, productId: red, plannedStems: 150 }, // 5 packs: room for one 4-pack order only
      { seasonId, productId: pink, plannedStems: 3000 },
      { seasonId, productId: white, plannedStems: 900 },
    ]);
    // by the whole order's size, the same for classic and double (27.11.2026)
    await db.insert(s.priceRules).values([
      { seasonId, dateFrom: "2026-01-01", dateTo: "2027-03-08", minStems: 120, pricePerStem: 200 },
      { seasonId, dateFrom: "2026-01-01", dateTo: "2027-03-08", minStems: 1_000, pricePerStem: 150 },
    ]);
  });

  const statusOf = async (id: string) => (await db.select().from(s.orders).where(eq(s.orders.id, id)))[0].status;
  const ok = <T>(r: T & { ok: boolean }) => {
    if (!r.ok) throw new Error((r as unknown as { error: string }).error);
    return r as Extract<T, { ok: true }>;
  };

  // created, then confirmed by hand: every order starts as `new`
  const placed = async (input: Parameters<typeof o.createOrder>[0]) => {
    const r = ok(await o.createOrder(input, actor));
    ok(await o.confirmOrder(r.id, actor));
    return r;
  };

  it("an agreed price beats the grid in every later step, on a prepaid order too; cleared, the grid is back (Nikita 30.12.2026)", async () => {
    const none = { classic: null, double: null };
    const card = async (id: string) => {
      const c = (await o.orderCard(id))!;
      return { total: c.order.total, prices: c.items.map((i) => i.unitPrice), status: c.order.status, view: o.orderView(c) };
    };
    const made = await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 10 }], start: "hold", agreed: { classic: 130, double: null } }, actor);
    if (!made.ok) throw new Error(made.error);
    const stems = (await o.orderCard(made.id))!.items[0].qtyStems;
    expect(await card(made.id)).toMatchObject({ total: stems * 130, prices: [130], view: { priceDay: null } }); // not «по сетке на …» in the texts
    // the grid doesn't come back with another %, more packs or a new type; the double has no agreed price yet
    expect((await o.setPrepaymentPct(made.id, 60, actor)).ok).toBe(true);
    expect((await o.editItems(made.id, { existing: [], added: [{ productId: pink, qtyPacks: 1 }, { productId: white, qtyPacks: 1 }] }, actor)).ok).toBe(true);
    expect((await card(made.id)).prices.sort()).toEqual([130, 130, 200]);

    expect((await o.recordPayment(made.id, { amount: 1_000_000, method: "cash", paid: true, invoiceRef: "", note: "" }, actor)).ok).toBe(false); // more than the order
    const due = (await card(made.id)).view.prepaymentDue;
    expect((await o.recordPayment(made.id, { amount: due, method: "cash", paid: true, invoiceRef: "", note: "" }, actor)).ok).toBe(true);
    expect((await o.setAgreedPrice(made.id, { classic: 140, double: 300 }, actor)).ok).toBe(true);
    const paid = await card(made.id);
    expect(paid.status).toBe("prepaid");
    expect(paid.prices.sort()).toEqual([140, 140, 300]);

    expect(await o.setAgreedPrice(made.id, { classic: 0, double: null }, actor)).toMatchObject({ ok: false });
    expect(await o.setAgreedPrice(made.id, { classic: NaN, double: null }, actor)).toMatchObject({ ok: false });
    expect((await o.setAgreedPrice(made.id, none, actor)).ok).toBe(true);
    expect((await card(made.id)).prices).toEqual([200, 200, 200]);
    const log = (await o.orderCard(made.id))!.events.map(({ e }) => describeEvent(e)).join("\n").replace(/\u00a0/g, " ");
    expect(log).toContain("Договорная цена за тюльпан: классические 140 ₸, пионовидные 300 ₸");
    expect(log).toContain("Договорная цена снята");
    expect(log).not.toContain("по сетке на");

    // an invoice out is for the old sum; the site can't name a price
    const inv = await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 10 }], start: "invoice" }, actor);
    if (!inv.ok) throw new Error(inv.error);
    expect(await o.setAgreedPrice(inv.id, { classic: 100, double: null }, actor)).toMatchObject({ ok: false, error: expect.stringContaining("отмените ожидаемую оплату") });
    expect(await o.createOrder({ ...base, createdBy: "client", lines: [{ productId: pink, qtyPacks: 10 }], agreed: { classic: 1, double: null } }, null)).toMatchObject({ ok: false });
  });

  it("the Склад as an Excel sheet: the numbers of the screen; the waybill's comment is kept apart from the internal one", async () => {
    const made = await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 10 }], start: "hold" }, actor);
    if (!made.ok) throw new Error(made.error);
    await o.setComments(made.id, { commentInternal: "второй заказ", commentWaybill: "Забирает водитель" });
    const c = (await o.orderCard(made.id))!;
    expect(c.order).toMatchObject({ commentInternal: "второй заказ", commentWaybill: "Забирает водитель" });
    const n = c.items[0].qtyStems;
    const rows = readXlsx(await stockXlsx(seasonId));
    expect(rows[0].slice(1, 9)).toEqual(["Сорт", "Цвет", "Тип", "Всего, шт", "Забронировано, шт", "Продано, шт", "Выдано, шт", "Свободно, шт"]);
    expect(rows.find((r) => r[1] === "Розовый классический")?.slice(2)).toEqual(["розовый", "классический", "3000", String(n), "0", "0", String(3000 - n), "да"]);
    expect(rows).toHaveLength(4);
  });

  it("starts every order as new, holding no stock until it is confirmed", async () => {
    const [a, b] = await Promise.all([
      o.createOrder({ ...base, lines: [{ productId: red, qtyPacks: 4 }] }, actor),
      o.createOrder({ ...base, phone: "+77770000002", lines: [{ productId: pink, qtyPacks: 20 }] }, actor), // 120 000 ₸: big ones too
    ]);
    expect([ok(a).status, ok(b).status]).toEqual(["new", "new"]);
    expect((await available(seasonId)).get(red)).toBe(150);
    ok(await o.confirmOrder(ok(a).id, actor));
    expect((await available(seasonId)).get(red)).toBe(30);
    // a second order for the same last flowers can't be confirmed while the stock is taken
    const c = ok(await o.createOrder({ ...base, lines: [{ productId: red, qtyPacks: 4 }] }, actor));
    expect(c.shortages).toHaveLength(1);
    expect(await o.confirmOrder(c.id, actor)).toEqual({ ok: false, error: "Не хватает: Красный классический — свободно 1 пач., запрошено 4" });
  });

  it("parallel confirms of two new orders keep the stock whole", async () => {
    const a = ok(await o.createOrder({ ...base, lines: [{ productId: red, qtyPacks: 4 }] }, actor));
    const b = ok(await o.createOrder({ ...base, lines: [{ productId: red, qtyPacks: 4 }] }, actor));
    expect([a.status, b.status]).toEqual(["new", "new"]);
    const results = await Promise.all([o.confirmOrder(a.id, actor), o.confirmOrder(b.id, actor)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect((await available(seasonId)).get(red)).toBe(30);
  });

  it("charges the fridge by the day from the order day to pickup, on top of the flowers", async () => {
    const today = almatyDay(new Date());
    await db.update(s.seasons).set({ pickupFrom: today, pickupTo: addDays(today, 10) });
    const pickupDate = addDays(today, 3);
    const { id } = ok(await o.createOrder({ ...base, pickupDate, storage: true, lines: [{ productId: pink, qtyPacks: 4 }] }, actor));
    const row = async () => (await db.select().from(s.orders).where(eq(s.orders.id, id)))[0];
    expect(await row()).toMatchObject({ subtotal: 24_000, storageFee: 3_000, total: 27_000 });
    // a discount is on the flowers; the fridge stays
    ok(await o.setDiscount(id, 2_400, "постоянный клиент", actor));
    expect(await row()).toMatchObject({ discountAmount: 2_400, storageFee: 3_000, total: 24_600 });
    const [item] = await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, id));
    ok(await o.editItems(id, { existing: [{ itemId: item.id, qtyPacks: 5 }], added: [] }, actor));
    expect(await row()).toMatchObject({ subtotal: 30_000, total: 30_600 });
    const card = (await o.orderCard(id))!;
    expect(card.money.prepayment).toBe(12_240); // 40 % of the whole total, fridge included
    expect(o.orderView(card)).toMatchObject({ storageDays: 3, storageFee: 3_000 });
    const plain = ok(await o.createOrder({ ...base, pickupDate, lines: [{ productId: pink, qtyPacks: 4 }] }, actor));
    expect((await db.select().from(s.orders).where(eq(s.orders.id, plain.id)))[0]).toMatchObject({ storageFee: 0, total: 24_000 });
  });

  it("numbers orders with eight random digits, 4829-1573", async () => {
    const a = ok(await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 4 }] }, actor));
    const b = ok(await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 4 }] }, actor));
    expect([a.number, b.number]).toEqual([expect.stringMatching(/^[1-9]\d{3}-\d{4}$/), expect.stringMatching(/^[1-9]\d{3}-\d{4}$/)]); // no year, no counter
    expect(a.number).not.toBe(b.number);
    const found = await o.orderList({ seasonId, statuses: [], q: a.number.replace("-", "") }); // typed without the dash
    expect(found.map((r) => r.number)).toEqual([a.number]);
  });

  it("refuses orders below the minimum or without a price", async () => {
    const r = await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 3 }] }, actor);
    expect(r).toEqual({ ok: false, error: "Минимальный заказ — 120 шт, сейчас 90" });
    const r2 = await o.createOrder({ ...base, pct: 50, lines: [{ productId: white, qtyPacks: 4 }] }, actor);
    expect(r2.ok).toBe(true);
    await db.delete(s.priceRules);
    const r3 = await o.createOrder({ ...base, lines: [{ productId: white, qtyPacks: 4 }] }, actor);
    expect(r3.ok).toBe(false);
  });

  it("«без предоплаты»: the manager's order goes straight to «Предоплачен», the bot and the site can't ask for it (call 14.12.2026)", async () => {
    const r = ok(await o.createOrder({ ...base, pct: 0, start: "hold", lines: [{ productId: pink, qtyPacks: 4 }] }, actor));
    expect(r.status).toBe("prepaid");
    expect((await o.createOrder({ ...base, pct: 0, createdBy: "client", lines: [{ productId: pink, qtyPacks: 4 }] }, null)).ok).toBe(false);
    const { id } = ok(await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 4 }] }, actor));
    expect((await o.setPrepaymentPct(id, 0, null)).ok).toBe(false); // the bot
    ok(await o.setPrepaymentPct(id, 0, actor));
    ok(await o.confirmOrder(id, actor));
    expect(await o.orderStatus(id)).toBe("prepaid"); // no hold to run out
  });

  it("white only with other colours, 1 pack per 7 packs of a client's order; the manager may book more (client 17.12.2026)", async () => {
    const over = await o.createOrder({ ...base, createdBy: "client", lines: [{ productId: white, qtyPacks: 1 }, { productId: pink, qtyPacks: 5 }] }, null);
    expect(over).toEqual({ ok: false, error: "Белые — только вместе с другими цветами: 1 пачка белых на каждые 7 пачек заказа. Сейчас белых 1 пач. из 6, можно 0." });
    const alone = await o.createOrder({ ...base, phone: "+77770000004", createdBy: "client", lines: [{ productId: white, qtyPacks: 7 }] }, null);
    expect(alone).toEqual({ ok: false, error: "Белые — только вместе с другими цветами: 1 пачка белых на каждые 7 пачек заказа. Сейчас белых 7 пач. из 7, можно 1." });
    ok(await o.createOrder({ ...base, phone: "+77770000003", createdBy: "client", lines: [{ productId: white, qtyPacks: 1 }, { productId: pink, qtyPacks: 6 }] }, null)); // 7 packs: 1 white
    ok(await o.createOrder({ ...base, lines: [{ productId: white, qtyPacks: 4 }] }, actor));
  });

  it("prices the whole order by its size, classic and double alike: past 1 000 stems every line is cheaper", async () => {
    const { id } = ok(await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 30 }, { productId: white, qtyPacks: 2 }] }, actor));
    const total = async () => (await db.select().from(s.orders).where(eq(s.orders.id, id)))[0].total;
    expect(await total()).toBe(960 * 200);
    const w = (await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, id))).find((i) => i.productId === white)!;
    ok(await o.editItems(id, { existing: [{ itemId: w.id, qtyPacks: 4 }], added: [] }, actor));
    expect(await total()).toBe(1_020 * 150);
  });

  it("leaves orders from negotiable_from_stems on to Tatiana: the client can't place one, she can", async () => {
    await db.update(s.seasons).set({ settings: { ...DEFAULT_SETTINGS, full_prepay_discount_pct: 10, min_order_stems: 120, negotiable_from_stems: 600 } });
    const lines = [{ productId: pink, qtyPacks: 20 }];
    expect(await o.createOrder({ ...base, createdBy: "client", lines }, null)).toEqual({ ok: false, error: "От 600 шт цена договорная — напишите нам в WhatsApp" });
    expect((await o.createOrder({ ...base, createdBy: "client", lines: [{ productId: pink, qtyPacks: 19 }] }, null)).ok).toBe(true);
    expect((await o.createOrder({ ...base, lines }, actor)).ok).toBe(true);
  });

  it("goes confirmed → prepaid → issued with money and events", async () => {
    const { id } = await placed({ ...base, lines: [{ productId: pink, qtyPacks: 4 }] }); // 24 000 ₸, 40 % = 9 600
    expect(await statusOf(id)).toBe("confirmed");

    ok(await o.recordPayment(id, { amount: 5_000, method: "kaspi_invoice", paid: true, invoiceRef: "K1", note: "" }, actor));
    expect(await statusOf(id)).toBe("confirmed");
    ok(await o.recordPayment(id, { amount: 4_600, method: "kaspi_invoice", paid: false, invoiceRef: "K2", note: "" }, actor));
    expect(await statusOf(id)).toBe("confirmed"); // an issued invoice is not money yet
    const [inv] = await db.select().from(s.payments).where(eq(s.payments.status, "pending"));
    ok(await o.markInvoicePaid(inv.id, actor));
    expect(await statusOf(id)).toBe("prepaid");
    const [order] = await db.select().from(s.orders).where(eq(s.orders.id, id));
    expect(order.priceLockedAt).not.toBeNull();

    expect((await o.recordPayment(id, { amount: 20_000, method: "cash", paid: true, invoiceRef: "", note: "" }, actor)).ok).toBe(false);
    expect((await o.issueOrder(id, actor)).ok).toBe(false); // owes 14 400: nothing handed out with a debt (Nikita 17.12.2026)
    ok(await o.recordPayment(id, { amount: 14_400, method: "cash", paid: true, invoiceRef: "", note: "" }, actor));
    ok(await o.issueOrder(id, actor));
    expect(await statusOf(id)).toBe("issued");
    const items = await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, id));
    expect(items[0].issuedStems).toBe(120);
    expect((await available(seasonId)).get(pink)).toBe(3000 - 120);

    const card = await o.orderCard(id);
    expect(card!.money).toMatchObject({ paid: 24_000, balance: 0, paidInFull: true });
    const changes = card!.events.filter((e) => e.e.type === "status_change").map((e) => e.e.toStatus);
    expect(changes).toEqual(["issued", "prepaid", "confirmed", "new"]);
    expect((await o.cancelOrder(id, "передумали", actor)).ok).toBe(false);
  });

  it("issues partly by lines, then the rest, only once nothing is owed (spec §5.5)", async () => {
    // 6 packs × 30 × 200 = 36 000 ₸, prepayment 40 % = 14 400
    const { id } = await placed({ ...base, lines: [{ productId: pink, qtyPacks: 4 }, { productId: red, qtyPacks: 2 }] });
    ok(await o.recordPayment(id, { amount: 14_400, method: "cash", paid: true, invoiceRef: "", note: "" }, actor));
    const itemOf = async (productId: string) =>
      (await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, id))).find((i) => i.productId === productId)!;
    const [p, r] = [await itemOf(pink), await itemOf(red)];

    expect((await o.issueOrder(id, actor, { [p.id]: 3 })).ok).toBe(false); // a part with a debt: no (Nikita 17.12.2026)
    ok(await o.recordPayment(id, { amount: 21_600, method: "kaspi_invoice", paid: true, invoiceRef: "", note: "" }, actor));
    expect((await o.issueOrder(id, actor, { [p.id]: 5 })).ok).toBe(false); // more than ordered
    expect((await o.issueOrder(id, actor, {})).ok).toBe(false); // nothing handed out
    ok(await o.issueOrder(id, actor, { [p.id]: 3 }));
    expect(await statusOf(id)).toBe("prepaid");
    expect([(await itemOf(pink)).issuedStems, (await itemOf(red)).issuedStems]).toEqual([90, 0]);
    expect((await available(seasonId)).get(pink)).toBe(3000 - 120); // the reserve still holds the whole line

    // the rest is a full issue
    ok(await o.issueOrder(id, actor, { [p.id]: 1, [r.id]: 2 }));
    expect(await statusOf(id)).toBe("issued");
    const card = await o.orderCard(id);
    expect(card!.money).toMatchObject({ paid: 36_000, paidInFull: true });
    expect(card!.events.map((e) => e.e.payload.issued).filter(Boolean)).toEqual(["Розовый классический 3 пач."]);
  });

  it("issues a confirmed order only whole with full payment", async () => {
    const { id } = await placed({ ...base, lines: [{ productId: pink, qtyPacks: 4 }] }); // nothing paid
    const [item] = await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, id));
    expect((await o.issueOrder(id, actor, { [item.id]: 2 })).ok).toBe(false);
    expect((await o.issueOrder(id, actor)).ok).toBe(false); // owes 24 000
    ok(await o.recordPayment(id, { amount: 24_000, method: "cash", paid: true, invoiceRef: "", note: "" }, actor));
    ok(await o.issueOrder(id, actor));
    const card = await o.orderCard(id);
    expect(card!.order.status).toBe("issued");
    expect(card!.money).toMatchObject({ paid: 24_000, paidInFull: true });
  });

  it("a client who didn't come: the order is cancelled, the flowers go back, the prepayment stays", async () => {
    const { id } = await placed({ ...base, lines: [{ productId: pink, qtyPacks: 4 }] });
    ok(await o.recordPayment(id, { amount: 9_600, method: "kaspi_invoice", paid: true, invoiceRef: "", note: "" }, actor));
    expect(await statusOf(id)).toBe("prepaid");
    const free = (await available(seasonId)).get(pink)!;
    ok(await o.cancelOrder(id, "Не приехал за заказом 06.03", actor));
    const card = await o.orderCard(id);
    expect(card!.order).toMatchObject({ status: "cancelled", cancelReason: "Не приехал за заказом 06.03" });
    expect(card!.money.paid).toBe(9_600); // compensation: nothing is refunded (Nikita 09.11.2026)
    expect((await available(seasonId)).get(pink)).toBe(free + 120);
  });

  it("Склад: who holds what, a new pack size for new orders only, deleting only a product no order had", async () => {
    const { holds } = await import("./catalog");
    const st = await import("./settings");
    const a = await placed({ ...base, lines: [{ productId: pink, qtyPacks: 4 }] });
    ok(await o.createOrder({ ...base, phone: "+77770000002", lines: [{ productId: pink, qtyPacks: 4 }] }, actor)); // new: holds nothing
    expect((await holds(seasonId)).map((h) => [h.number, h.status, h.qtyPacks, h.client])).toEqual([[a.number, "confirmed", 4, "Цветы на Абая"]]);

    const free = (await available(seasonId)).get(pink);
    expect(await st.setPackSize(seasonId, 0)).toMatchObject({ ok: false });
    ok(await st.setPackSize(seasonId, 25));
    expect((await db.select().from(s.seasons).where(eq(s.seasons.id, seasonId)))[0].settings.pack_size).toBe(25);
    expect((await db.select().from(s.products).where(eq(s.products.id, pink)))[0].packSize).toBe(25);
    expect((await available(seasonId)).get(pink)).toBe(free); // stock is flowers, not packs
    const [old] = await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, a.id));
    expect(old).toMatchObject({ packSize: 30, qtyStems: 120 }); // sold in packs of 30, stays so
    const b = ok(await o.createOrder({ ...base, phone: "+77770000003", lines: [{ productId: pink, qtyPacks: 5 }] }, actor));
    expect((await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, b.id)))[0]).toMatchObject({ packSize: 25, qtyStems: 125 });

    ok(await o.cancelOrder(a.id, "передумал", actor)); // even a cancelled order keeps its product
    expect(await st.deleteProduct(pink)).toMatchObject({ ok: false, error: expect.stringContaining(a.number) });
    expect(await st.deleteProduct(white)).toEqual({ ok: true }); // no orders: gone with its plan
    expect(await db.select().from(s.products).where(eq(s.products.id, white))).toEqual([]);
    expect(await db.select().from(s.stockPlans).where(eq(s.stockPlans.productId, white))).toEqual([]);
  });

  it("expires a hold by itself and resumes it at today's price", async () => {
    const { id } = await placed({ ...base, lines: [{ productId: red, qtyPacks: 5 }] });
    expect((await available(seasonId)).get(red)).toBe(0);
    await db.update(s.orders).set({ holdUntil: new Date(Date.now() - 1000) }).where(eq(s.orders.id, id));
    expect(await o.expireHolds()).toBe(1);
    expect(await statusOf(id)).toBe("expired");
    expect((await available(seasonId)).get(red)).toBe(150);
    expect((await o.recordPayment(id, { amount: 100, method: "cash", paid: true, invoiceRef: "", note: "" }, actor)).ok).toBe(false);

    await db.update(s.priceRules).set({ pricePerStem: 250 }).where(eq(s.priceRules.pricePerStem, 200));
    ok(await o.resumeOrder(id, actor));
    const [order] = await db.select().from(s.orders).where(eq(s.orders.id, id));
    expect(order.status).toBe("confirmed");
    expect(order.total).toBe(150 * 250);
    expect(order.holdUntil!.getTime()).toBeGreaterThan(Date.now() + 2 * 86_400_000);
  });

  it("a booking with a part of the prepayment on it doesn't lapse (30.12.2026)", async () => {
    const { id } = ok(await o.createOrder({ ...base, phone: "+996 555 123 456", lines: [{ productId: red, qtyPacks: 5 }], start: "hold" }, actor)); // a number from another country
    ok(await o.recordPayment(id, { amount: 5_000, method: "cash", paid: true, invoiceRef: "", note: "" }, actor));
    await db.update(s.orders).set({ holdUntil: new Date(Date.now() - 1000) }).where(eq(s.orders.id, id));
    expect(await o.expireHolds()).toBe(0);
    expect(await statusOf(id)).toBe("confirmed");
    expect((await available(seasonId)).get(red)).toBe(0); // the flowers stay put aside
    const card = (await o.orderCard(id))!;
    expect(card.client.phone).toBe("+996555123456");
    expect(o.orderView(card)).toMatchObject({ holdUntil: null, paid: 5_000 }); // no «бронь до» with a day gone by
    // the money given back: an ordinary booking again
    await db.delete(s.payments).where(eq(s.payments.orderId, id));
    expect(await o.expireHolds()).toBe(1);
  });

  it("«Вручную» skips «Новый»: a hold, an awaited Kaspi invoice, a cash prepayment (К28)", async () => {
    const lines = [{ productId: pink, qtyPacks: 4 }]; // 24 000 ₸, 40 % = 9 600
    const hold = ok(await o.createOrder({ ...base, lines, start: "hold", email: " Aigul@Mail.KZ " }, actor));
    const [h] = await db.select().from(s.orders).where(eq(s.orders.id, hold.id));
    expect(h).toMatchObject({ status: "confirmed" });
    expect(h.priceLockedAt).not.toBeNull(); // the grid of the booking day (price_lock_on "confirmed" by default)
    expect(Math.abs(h.holdUntil!.getTime() - Date.now() - 3 * 86_400_000)).toBeLessThan(60_000);
    expect((await available(seasonId)).get(pink)).toBe(3000 - 120);
    const client = async () => (await db.select().from(s.clients).where(eq(s.clients.phone, base.phone)))[0];
    expect((await client()).email).toBe("aigul@mail.kz");

    const inv = ok(await o.createOrder({ ...base, lines, start: "invoice" }, null)); // the site's «Оплатить предоплату» too
    expect(inv.status).toBe("confirmed");
    const [p] = await db.select().from(s.payments).where(eq(s.payments.orderId, inv.id));
    expect(p).toMatchObject({ kind: "prepayment", method: "kaspi_invoice", status: "pending", amount: 9_600 });
    expect(o.orderView((await o.orderCard(inv.id))!).invoice).toBe(9_600);
    ok(await o.markInvoicePaid(p.id, actor));
    expect(await statusOf(inv.id)).toBe("prepaid");

    const cash = ok(await o.createOrder({ ...base, lines, start: "paid" }, actor));
    expect(cash.status).toBe("prepaid");
    const card = (await o.orderCard(cash.id))!;
    expect(card.money).toMatchObject({ paid: 9_600, balance: 14_400 });
    expect(card.events.filter((e) => e.e.type === "status_change").map((e) => e.e.toStatus).sort()).toEqual(["confirmed", "prepaid"]); // one transaction, one timestamp
    expect((await client()).email).toBe("aigul@mail.kz"); // an order without e-mail keeps the one on file

    expect(await o.createOrder({ ...base, lines: [{ productId: red, qtyPacks: 6 }], start: "hold" }, actor)).toEqual({
      ok: false,
      error: "Не хватает: Красный классический — свободно 5 пач., запрошено 6",
    });
    expect((await o.createOrder({ ...base, lines, start: "paid" }, null)).ok).toBe(false);
    expect((await o.createOrder({ ...base, lines, start: "hold", email: "aigul@" }, actor)).ok).toBe(false);
  });

  it("online payment (spec §20): the link awaits, the callback pays once, a wrong sum changes nothing, a voided link still counts", async () => {
    const r = ok(await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 10 }], start: "hold" }, null));
    const due = (await o.orderCard(r.id))!.money.prepaymentDue;
    expect(await o.openOnlinePayment(r.id, "A", due + 1)).toEqual({ ok: false, error: "Сумма к оплате изменилась — обновите страницу" });
    ok(await o.openOnlinePayment(r.id, "A", due));
    ok(await o.openOnlinePayment(r.id, "B", due)); // pressed again: link A is void
    const pays = async () => (await db.select().from(s.payments).where(eq(s.payments.orderId, r.id))).map((p) => `${p.invoiceRef} ${p.method} ${p.status}`).sort();
    expect(await pays()).toEqual(["A online cancelled", "B online pending"]);

    ok(await o.settleOnline({ ref: "B", amount: due - 1, paid: true })); // another sum: unpaid, an alert for Tatiana
    ok(await o.settleOnline({ ref: "B", amount: due, paid: false })); // declined: the link stays awaited
    expect(await statusOf(r.id)).toBe("confirmed");
    const alerts = await db.select().from(s.orderEvents).where(and(eq(s.orderEvents.orderId, r.id), eq(s.orderEvents.type, "notification")));
    expect(alerts).toHaveLength(1);

    ok(await o.settleOnline({ ref: "B", amount: due, paid: true }));
    ok(await o.settleOnline({ ref: "B", amount: due, paid: true })); // the acquirer repeats the callback
    expect(await statusOf(r.id)).toBe("prepaid");
    expect(await pays()).toEqual(["A online cancelled", "B online paid"]);

    ok(await o.settleOnline({ ref: "A", amount: due, paid: true })); // the old link paid late: the money is in all the same
    expect(await pays()).toEqual(["A online paid", "B online paid"]);
    expect(await o.settleOnline({ ref: "nope", amount: due, paid: true })).toEqual({ ok: false, error: "платёж nope не найден" });

    const inv = ok(await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 10 }], start: "invoice" }, null));
    expect(await o.openOnlinePayment(inv.id, "C", due)).toEqual({ ok: false, error: "Счёт Kaspi уже выставлен — оплатите его в приложении Kaspi" });
  });

  it("the manager's own % for one order: the prepayment and the rest follow, the price stays; the bot keeps the season's steps (17.12.2026)", async () => {
    expect((await o.createOrder({ ...base, pct: 25, lines: [{ productId: pink, qtyPacks: 4 }] }, null)).ok).toBe(false); // the bot
    const { id } = ok(await o.createOrder({ ...base, pct: 25, lines: [{ productId: pink, qtyPacks: 4 }], start: "hold" }, actor)); // 24 000 ₸
    const view = async () => o.orderView((await o.orderCard(id))!);
    expect(await view()).toMatchObject({ pct: 25, total: 24_000, prepayment: 6_000, balance: 24_000 });
    expect((await o.setPrepaymentPct(id, 35, null)).ok).toBe(false);
    expect((await o.setPrepaymentPct(id, 101, actor)).ok).toBe(false);
    ok(await o.setPrepaymentPct(id, 35, actor));
    expect(await view()).toMatchObject({ pct: 35, total: 24_000, prepayment: 8_400 });
    ok(await o.recordPayment(id, { amount: 8_400, method: "cash", paid: true, invoiceRef: "", note: "" }, actor));
    expect(await view()).toMatchObject({ paid: 8_400, balance: 15_600 });
    expect(await statusOf(id)).toBe("prepaid");
  });

  it("a new client from the site, the bot or WhatsApp is «Новый»; a type the manager set stays (17.12.2026)", async () => {
    const typeOf = async (phone: string) => (await db.select().from(s.clients).where(eq(s.clients.phone, phone)))[0].clientType;
    ok(await o.createOrder({ ...base, phone: "+77770000011", lines: [{ productId: pink, qtyPacks: 4 }], createdBy: "client" }, null));
    expect(await typeOf("+77770000011")).toBe("new");
    await whatsappConversation("+77770000012");
    expect(await typeOf("+77770000012")).toBe("new");
    ok(await o.createOrder({ ...base, phone: "+77770000012", lines: [{ productId: pink, qtyPacks: 4 }], clientType: "reseller" }, actor)); // «Вручную»
    ok(await o.createOrder({ ...base, phone: "+77770000012", lines: [{ productId: pink, qtyPacks: 4 }] }, null)); // then the bot
    expect(await typeOf("+77770000012")).toBe("reseller");
  });

  it("parts are paid against the awaited invoice: the rest stays awaited, the last part closes it (8642-1917, 30.12.2026)", async () => {
    const { id } = ok(await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 4 }], start: "invoice" }, actor)); // 24 000 ₸, an invoice for 9 600
    const card = async () => (await o.orderCard(id))!;
    const part = { method: "kaspi_invoice" as const, paid: true, invoiceRef: "", note: "" };
    const [inv] = (await card()).payments;

    ok(await o.recordPayment(id, { ...part, amount: 5_000, note: "Шынар" }, actor)); // «Частичная оплата»: no invoice named
    let c = await card();
    expect(c.payments.map((p) => [p.status, p.amount])).toEqual([["paid", 5_000], ["pending", 4_600]]);
    expect(c.money).toMatchObject({ paid: 5_000, prepaymentDue: 4_600, balance: 19_000 });
    expect(c.order.status).toBe("confirmed");

    expect((await o.recordPayment(id, { ...part, amount: 19_001, invoiceId: inv.id }, actor)).ok).toBe(false); // more than the order owes
    ok(await o.recordPayment(id, { ...part, amount: 4_800, note: "Мунара", invoiceId: inv.id }, actor)); // from the invoice's window, a bit over the rest
    c = await card();
    expect(c.payments.map((p) => [p.status, p.amount, p.note])).toEqual([["paid", 5_000, "Шынар"], ["paid", 4_800, "Мунара"]]); // nothing left to close by mistake
    expect(c.money).toMatchObject({ paid: 9_800, prepaymentDue: 0, balance: 14_200 });
    expect(c.order.status).toBe("prepaid");

    // the window of the closed invoice left open on a phone
    expect(await o.recordPayment(id, { ...part, amount: 4_800, invoiceId: inv.id }, actor)).toEqual({ ok: false, error: "Счёт уже закрыт — обновите страницу" });
    ok(await o.recordPayment(id, { ...part, amount: 4_200, method: "cash" }, actor)); // the balance comes in parts too
    ok(await o.recordPayment(id, { ...part, amount: 10_000, method: "cash" }, actor));
    expect((await card()).money.balance).toBe(0);
    ok(await o.issueOrder(id, actor));
  });

  it("the payment window: when the money came, how, the receipt; «На выдаче» only paid in full (17.12.2026)", async () => {
    const { id } = ok(await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 4 }], start: "hold" }, actor)); // 24 000 ₸, 40 % = 9 600
    const at = new Date("2026-12-15T09:30:00Z");
    const pdf = { name: "kaspi.pdf", type: "application/pdf", data: Buffer.from("%PDF-1.4 test") };
    const pay = { amount: 9_600, method: "kaspi_qr" as const, paid: true, invoiceRef: "", note: "" };
    expect((await o.recordPayment(id, { ...pay, paidAt: new Date(Date.now() + 3_600_000) }, actor)).ok).toBe(false); // ahead of now
    expect((await o.recordPayment(id, { ...pay, receipt: { name: "x.svg", type: "image/svg+xml", data: Buffer.from("<svg/>") } }, actor)).ok).toBe(false);
    ok(await o.recordPayment(id, { ...pay, paidAt: at, receipt: pdf }, actor));
    let card = (await o.orderCard(id))!;
    const [pre] = card.payments;
    expect(pre).toMatchObject({ method: "kaspi_qr", paidAt: at });
    expect(card.receipts.has(pre.id)).toBe(true);
    expect(await o.receiptFile(pre.id)).toMatchObject({ name: "kaspi.pdf", type: "application/pdf", orderId: id });
    expect(await statusOf(id)).toBe("prepaid");
    expect((await o.markReady(id, actor)).ok).toBe(false); // 14 400 still owed: the waybill waits
    // the balance as a Kaspi invoice, closed with its time and a photo of the receipt
    ok(await o.recordPayment(id, { amount: 14_400, method: "kaspi_invoice", paid: false, invoiceRef: "K9", note: "" }, actor));
    const inv = (await o.orderCard(id))!.payments.find((p) => p.status === "pending")!;
    ok(await o.markInvoicePaid(inv.id, actor, { paidAt: at, receipt: { name: "чек.jpg", type: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff]) } }));
    card = (await o.orderCard(id))!;
    expect(card.money.balance).toBe(0);
    expect(card.receipts.size).toBe(2);
    ok(await o.markReady(id, actor));
    expect(await statusOf(id)).toBe("ready");
    // the receipt came later or was the wrong one: attached again, replaced
    ok(await o.attachReceipt(pre.id, { name: "new.png", type: "image/png", data: Buffer.from([0x89, 0x50]) }, actor));
    expect((await o.receiptFile(pre.id))?.name).toBe("new.png");
  });

  it("the register of issued orders holds those handed out on the days asked (17.12.2026)", async () => {
    const { id } = ok(await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 4 }], start: "hold" }, actor));
    ok(await o.recordPayment(id, { amount: 24_000, method: "cash", paid: true, invoiceRef: "", note: "" }, actor));
    ok(await o.issueOrder(id, actor));
    const today = almatyDay(new Date());
    const number = (await o.orderCard(id))!.order.number;
    expect((await o.issuedBetween(today, today)).map((r) => [r.number, r.total])).toEqual([[number, 24_000]]);
    expect(await o.issuedBetween(addDays(today, 1), addDays(today, 2))).toEqual([]);
  });

  it("a booking keeps the grid of its day for any prepayment % (К28)", async () => {
    const { id } = ok(await o.createOrder({ ...base, pickupDate: "2027-03-06", lines: [{ productId: pink, qtyPacks: 4 }], start: "hold" }, actor)); // 200 ₸
    // booked two days ago; since then the grid went up
    const lockDay = addDays(almatyDay(new Date()), -2);
    const then = new Date(Date.now() - 2 * 86_400_000);
    await db.update(s.orders).set({ priceLockedAt: then }).where(eq(s.orders.id, id));
    await db.update(s.orderItems).set({ createdAt: then }).where(eq(s.orderItems.orderId, id));
    await db.update(s.priceRules).set({ dateTo: lockDay });
    await db.insert(s.priceRules).values([
      { seasonId, dateFrom: addDays(lockDay, 1), dateTo: "2027-03-08", minStems: 120, pricePerStem: 250 },
      { seasonId, dateFrom: addDays(lockDay, 1), dateTo: "2027-03-08", minStems: 1_000, pricePerStem: 230 },
    ]);
    const total = async () => (await o.orderCard(id))!.order.total; // opening the card reprices
    expect(await total()).toBe(120 * 200);
    ok(await o.setPrepaymentPct(id, 100, actor));
    expect(await total()).toBe(120 * 180); // 10 % off the booking day's 200, not off today's 250
    ok(await o.setPrepaymentPct(id, 60, actor));
    expect(await total()).toBe(120 * 200);

    ok(await o.recordPayment(id, { amount: 14_400, method: "kaspi_invoice", paid: false, invoiceRef: "", note: "" }, actor));
    expect((await o.setPrepaymentPct(id, 100, actor)).ok).toBe(false); // the invoice is for the 60 % sum
    const [inv] = await db.select().from(s.payments).where(eq(s.payments.orderId, id));
    ok(await o.markInvoicePaid(inv.id, actor));
    expect(await statusOf(id)).toBe("prepaid");
    expect((await o.setPrepaymentPct(id, 100, actor)).ok).toBe(false);
  });

  it("100 % at least 30 days before pickup takes the season's 10 % off; another % or a nearer date pays the grid price (review 12.11.2026, Ц2)", async () => {
    // one price for any prepayment, 200 ₸
    const { id } = ok(await o.createOrder({ ...base, pct: 100, pickupDate: "2027-03-06", lines: [{ productId: white, qtyPacks: 4 }] }, actor));
    const total = async (orderId: string) => (await o.orderCard(orderId))!.order.total; // opening the card reprices
    expect(await total(id)).toBe(120 * 180);
    ok(await o.setPrepaymentPct(id, 40, actor));
    expect(await total(id)).toBe(120 * 200);

    const today = almatyDay(new Date());
    await db.update(s.seasons).set({ pickupFrom: today, pickupTo: addDays(today, 40) });
    const near = ok(await o.createOrder({ ...base, phone: "+77770000003", pct: 100, pickupDate: addDays(today, 29), lines: [{ productId: white, qtyPacks: 4 }] }, actor));
    expect(await total(near.id)).toBe(120 * 200);
  });

  it("cancels with a reason and frees the stock", async () => {
    const { id } = await placed({ ...base, lines: [{ productId: red, qtyPacks: 4 }] });
    expect((await o.cancelOrder(id, " ", actor)).ok).toBe(false);
    ok(await o.cancelOrder(id, "клиент передумал", actor));
    expect((await available(seasonId)).get(red)).toBe(150);
  });

  it("substitutes within one type and moves the reserve", async () => {
    const { id } = await placed({ ...base, lines: [{ productId: pink, qtyPacks: 4 }] });
    const [item] = await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, id));
    expect((await o.substituteItem(item.id, white, "", actor)).ok).toBe(false); // double for classic
    ok(await o.substituteItem(item.id, red, "розовых не хватило", actor));
    const m = await available(seasonId);
    expect([m.get(pink), m.get(red)]).toEqual([3000, 30]);
  });

  it("adds packs to a locked order at today's price as a new line", async () => {
    const { id } = await placed({ ...base, pct: 100, pickupDate: "2027-03-06", lines: [{ productId: pink, qtyPacks: 4 }] }); // 200 − 10 % = 180 ₸
    ok(await o.recordPayment(id, { amount: 21_600, method: "cash", paid: true, invoiceRef: "", note: "" }, actor));
    await db.update(s.priceRules).set({ pricePerStem: 211 }).where(eq(s.priceRules.pricePerStem, 200)); // − 10 % = 190
    const [item] = await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, id));
    ok(await o.editItems(id, { existing: [{ itemId: item.id, qtyPacks: 6 }], added: [] }, actor));
    const items = await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, id));
    expect(items.map((i) => [i.qtyPacks, i.unitPrice]).sort()).toEqual([
      [2, 190],
      [4, 180],
    ]);
    const [order] = await db.select().from(s.orders).where(eq(s.orders.id, id));
    expect(order.total).toBe(21_600 + 60 * 190);
  });

  it("corporate bouquets: the manager's, an agreed price, flowers off the same stock, no grid and no minimum", async () => {
    const bouquet = (count: number, price: number, lines: { productId: string; stems: number }[]) => ({ ...base, lines: [], bouquet: { count, price, lines } });
    expect(await o.createOrder(bouquet(10, 6_000, [{ productId: pink, stems: 10 }]), null)).toMatchObject({ ok: false, error: "Букеты оформляет менеджер" });
    expect((await o.createOrder(bouquet(10, 6_000, [{ productId: pink, stems: 10 }, { productId: pink, stems: 5 }]), actor)).ok).toBe(false); // twice
    // red has 150: 10 bouquets × 20 red don't fit, told in pieces
    expect(await o.createOrder({ ...bouquet(10, 6_000, [{ productId: red, stems: 20 }]), start: "hold" }, actor)).toMatchObject({
      ok: false,
      error: "Не хватает: Красный классический — свободно 150 шт, запрошено 200 шт",
    });

    // 5 bouquets of 10 pink + 5 white: 75 flowers, under the 120 minimum, priced as agreed
    const { id } = ok(await o.createOrder({ ...bouquet(5, 6_000, [{ productId: pink, stems: 10 }, { productId: white, stems: 5 }]), start: "hold" }, actor));
    const [order] = await db.select().from(s.orders).where(eq(s.orders.id, id));
    expect(order).toMatchObject({ status: "confirmed", bouquets: 5, bouquetPrice: 6_000, subtotal: 30_000, total: 30_000 });
    const items = await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, id));
    expect(items.map((i) => [i.qtyPacks, i.packSize, i.qtyStems, i.lineTotal]).sort()).toEqual([
      [5, 10, 50, 0],
      [5, 5, 25, 0],
    ]);
    const free = await available(seasonId);
    expect([free.get(pink), free.get(white)]).toEqual([3000 - 50, 900 - 25]);

    // another % keeps the agreed price; the composition isn't edited here
    ok(await o.setPrepaymentPct(id, 100, actor));
    expect((await db.select().from(s.orders).where(eq(s.orders.id, id)))[0].total).toBe(30_000);
    expect(await o.editItems(id, { existing: [], added: [{ productId: pink, qtyPacks: 1 }] }, actor)).toMatchObject({ ok: false });
    const view = o.orderView((await o.orderCard(id))!);
    expect(view.bouquets).toEqual({ count: 5, price: 6_000 });
  });

  it("sends a template through the provider and logs it", async () => {
    const { id } = ok(await o.createOrder({ ...base, lines: [{ productId: pink, qtyPacks: 4 }] }, actor));
    const sent: string[] = [];
    const r = await sendMessage(
      { phone: base.phone, text: "Заказ принят", templateKey: "booking", orderId: id },
      actor,
      { ...fakeProvider, send: async (m) => (sent.push(m.chatId), { messageId: "w-1" }) },
    );
    expect(r.ok).toBe(true);
    expect(sent).toEqual(["77770000001"]);
    const [msg] = await db.select().from(s.messages);
    expect(msg).toMatchObject({ status: "sent", externalMessageId: "w-1", templateKey: "booking", direction: "out" });

    const bad = await sendMessage({ phone: base.phone, text: "x", templateKey: "booking", orderId: id }, actor, {
      ...fakeProvider,
      send: async () => {
        throw new Error("channel offline");
      },
    });
    expect(bad.ok).toBe(false);
    const events = await db.select().from(s.orderEvents).where(eq(s.orderEvents.orderId, id));
    expect(events.map((e) => e.type).sort()).toEqual(["message_sent", "notification", "status_change"]);
  });
});
