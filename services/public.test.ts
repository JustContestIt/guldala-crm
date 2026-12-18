// Integration: the site's endpoints against real Postgres (TEST_DATABASE_URL), fake messaging provider
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { storageDays } from "@/lib/calc";
import { almatyDay } from "@/lib/format";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const enabled = !!process.env.TEST_DATABASE_URL;

describe.skipIf(!enabled)("public API", async () => {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const pub = await import("./public");
  const { POST } = await import("@/app/public/orders/route");

  let seasonId: string;
  let red: string;
  let pink: string;

  const post = (body: object, ip = "10.0.0.1") =>
    POST(new Request("http://crm/public/orders", { method: "POST", body: JSON.stringify(body), headers: { "x-forwarded-for": ip } }));
  const order = (items: { productId: string; packs: number }[], phone = "+77011111111", extra: object = {}) => ({
    items,
    prepaymentPct: 40,
    pickupDate: "2027-03-06",
    pickupSlot: "08:00–12:00",
    pickupMethod: "self",
    storage: false,
    client: { company: "Цветы на Абая", name: "Айгуль", phone, email: "shop@mail.kz", legalType: "ip", bin: "", orgName: "" },
    comment: "",
    source: "site",
    ...extra,
  });

  beforeEach(async () => {
    await db.execute(
      sql`truncate users, clients, seasons, products, price_rules, stock_plans, stock_adjustments, orders, order_items, payments, order_events, conversations, messages cascade`,
    );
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
      ])
      .returning();
    [red, pink] = ps.map((p) => p.id);
    await db.insert(s.stockPlans).values([
      { seasonId, productId: red, plannedStems: 150 }, // 5 packs
      { seasonId, productId: pink, plannedStems: 3000 },
    ]);
    await db.insert(s.priceRules).values([
      { seasonId, dateFrom: "2026-01-01", dateTo: "2027-01-31", minStems: 120, pricePerStem: 200 },
      { seasonId, dateFrom: "2026-01-01", dateTo: "2027-01-31", minStems: 1_000, pricePerStem: 150 },
      { seasonId, dateFrom: "2027-02-01", dateTo: "2027-03-08", minStems: 120, pricePerStem: 250 },
    ]);
  });

  it("saves every site order as new, small or big, and sends the booking", async () => {
    const res = await post(order([{ productId: pink, packs: 4 }]));
    expect(res.status).toBe(200);
    const r = await res.json();
    expect(r).toMatchObject({ orderNumber: expect.stringMatching(/^\d{4}-\d{4}$/), total: 24_000, prepaymentAmount: 9_600, pricesLockedAt: null });
    expect(r.holdUntil).toBeNull(); // no hold until Tatiana confirms
    const [o] = await db.select().from(s.orders);
    expect(o).toMatchObject({ status: "new", channel: "site", createdBy: "client", publicToken: r.token });
    const [msg] = await db.select().from(s.messages);
    expect(msg).toMatchObject({ templateKey: "booking", status: "sent" });

    const big = await (await post(order([{ productId: pink, packs: 20 }], "+77011111112"), "10.0.0.2")).json(); // 120 000 ₸
    const [n] = await db.select().from(s.orders).where(eq(s.orders.number, big.orderNumber));
    expect(n.status).toBe("new");
    expect(n.holdUntil).toBeNull();
  });

  it("a legal entity without an e-mail: accepted, only its name in the comment (call 14.12.2026); the bot's ИП keeps its word", async () => {
    const client = { company: "", name: "Айгуль", phone: "+77011111114", email: "", legalType: "legal", bin: "", orgName: "ИП Тестова А.А." };
    const res = await post(order([{ productId: pink, packs: 4 }], "+77011111114", { client }), "10.0.0.7");
    expect(res.status).toBe(200);
    const bot = { ...client, phone: "+77011111115", legalType: "ip" };
    expect((await post(order([{ productId: pink, packs: 4 }], "+77011111115", { client: bot }), "10.0.0.8")).status).toBe(200);
    const rows = await db.select().from(s.orders).orderBy(s.orders.createdAt);
    expect(rows.map((o) => o.commentClient)).toEqual(["Счёт на юр. лицо «ИП Тестова А.А.»", "Счёт на ИП «Тестова А.А.»"]);
  });

  it("an invoice for a person and the fridge by the day: in the comment, the total and the order page", async () => {
    const res = await post(order([{ productId: pink, packs: 4 }], "+77011111113", { storage: true, client: { company: "", name: "Айгуль", phone: "+77011111113", email: "a@mail.kz", legalType: "person", bin: "", orgName: "" } }), "10.0.0.6");
    expect(res.status).toBe(200);
    const fee = storageDays(almatyDay(new Date()), "2027-03-06") * 1000;
    const r = await res.json();
    expect(r.total).toBe(24_000 + fee);
    const [o] = await db.select().from(s.orders);
    expect(o).toMatchObject({ commentClient: "Счёт на физ. лицо", storageRequested: true, storageFee: fee });
    expect(await pub.orderByToken(r.token)).toMatchObject({ storageFee: fee, total: 24_000 + fee, storageDays: fee / 1000 });
    expect((await pub.seasonCurrent())!.season).toMatchObject({ packSize: DEFAULT_SETTINGS.pack_size, minStems: 120 });
  });

  it("refuses with a human text below the minimum and over stock, the client never gets a `new` order", async () => {
    expect(await (await post(order([{ productId: pink, packs: 3 }]), "10.0.0.3")).json()).toEqual({ error: "Минимальный заказ — 120 шт, сейчас 90" });
    const over = await post(order([{ productId: red, packs: 6 }]), "10.0.0.3");
    expect(over.status).toBe(400);
    expect((await over.json()).error).toBe("Не хватает: Красный классический — свободно 5 пач., запрошено 6");
    expect(await db.select().from(s.orders)).toHaveLength(0);
    expect((await post(order([{ productId: pink, packs: 4 }], "", { pickupDate: "" }), "10.0.0.3")).status).toBe(400);
  });

  it("limits one phone to 5 orders an hour", async () => {
    for (let i = 0; i < 5; i++) expect((await post(order([{ productId: pink, packs: 4 }], "+77012222222"), `10.0.1.${i}`)).status).toBe(200);
    const sixth = await post(order([{ productId: pink, packs: 4 }], "+77012222222"), "10.0.1.9");
    expect(sixth.status).toBe(429);
  });

  it("serves the order by its token with items, the client's own prepayment and the story so far", async () => {
    const { token } = await (await post(order([{ productId: pink, packs: 4 }], undefined, { prepaymentPct: 20 }), "10.0.0.4")).json(); // 20 % from the site (client 17.12.2026)
    const o = (await pub.orderByToken(token))!;
    expect(o).toMatchObject({
      orderNumber: expect.stringMatching(/^\d{4}-\d{4}$/),
      status: "new",
      prepaymentPct: 20,
      total: 24_000,
      paid: 0,
      prepaymentDue: 4_800,
      invoice: null,
      pickup: { date: "2027-03-06", slot: "08:00", method: "self", storage: false },
    });
    expect(o.items).toEqual([{ productId: pink, color: "pink", type: "classic", packs: 4, stems: 120, pricePerStem: 200, sum: 24_000 }]);
    expect(o.events.map((e) => e.type)).toEqual(["created"]);
    expect(await pub.orderByToken("00000000-0000-0000-0000-000000000000")).toBeNull();
  });

  it("season/current: the 100 % discount terms, the grid by the order's size, the negotiable threshold, stock minus reserves", async () => {
    await post(order([{ productId: red, packs: 4 }]), "10.0.0.5");
    expect((await pub.seasonCurrent())!.stock.find((x) => x.productId === red)).toMatchObject({ maxPacks: 5 }); // a new order holds nothing
    await db.update(s.orders).set({ status: "confirmed" }); // Tatiana confirmed it: 30 stems of red left
    const c = (await pub.seasonCurrent())!;
    expect(c.season).toMatchObject({ saleOpen: true, pickupFrom: "2027-03-01", pickupTo: "2027-03-08", peakHoursFrom: "2027-03-05" });
    expect(c.season.discount).toEqual({ pct: 10, minDays: 30 });
    expect(c.season.negotiableFrom).toBe(50_000);
    expect(c.priceGrid).toEqual([
      { periodEnd: "2027-01-31", minStems: 120, pricePerStem: 200 },
      { periodEnd: "2027-01-31", minStems: 1_000, pricePerStem: 150 },
      { periodEnd: "2027-03-08", minStems: 120, pricePerStem: 250 },
    ]);
    expect(c.stock.find((x) => x.productId === red)).toMatchObject({ color: "red", type: "classic", status: "few", maxPacks: 1 }); // one pack: «Ограниченное количество»
    expect(c.stock.find((x) => x.productId === pink)).toMatchObject({ status: "many", maxPacks: 100 }); // 3 000 > 2 000: «В наличии»
    await db.insert(s.stockAdjustments).values([
      { seasonId, productId: red, deltaStems: -1, reason: "test" }, // 29: less than a pack
      { seasonId, productId: pink, deltaStems: -1000, reason: "test" }, // 2 000 is still «Ограниченное количество»
    ]);
    const after = (await pub.seasonCurrent())!.stock;
    expect(after.find((x) => x.productId === red)).toMatchObject({ status: "none", maxPacks: 0 });
    expect(after.find((x) => x.productId === pink)).toMatchObject({ status: "few" });
    // «Сорта внутри» of the Склад go to the site as names (Nikita 10.12.2026)
    await db.update(s.products).set({ varieties: "Strong Love,  Royal Virgin , " }).where(eq(s.products.id, red));
    const stock = (await pub.seasonCurrent())!.stock;
    expect(stock.find((x) => x.productId === red)!.varieties).toEqual(["Strong Love", "Royal Virgin"]);
    expect(stock.find((x) => x.productId === pink)!.varieties).toEqual([]);

    // the catalog number with each variety; the PDF's list is every numbered one, off sale too (Nikita 15.12.2026)
    await db.update(s.products).set({ number: 9, isActive: false }).where(eq(s.products.id, red));
    const c2 = (await pub.seasonCurrent())!;
    expect(c2.stock.find((x) => x.productId === red)).toBeUndefined();
    expect(c2.stock.find((x) => x.productId === pink)).toMatchObject({ number: null });
    expect(c2.catalog).toEqual([{ number: 9, name: expect.any(String), color: "red", type: "classic", varieties: ["Strong Love", "Royal Virgin"] }]);
  });

  it("a double at the season's own price, 1 white pack per 7 of a client's order (client 17.12.2026)", async () => {
    await db
      .update(s.seasons)
      .set({ settings: { ...DEFAULT_SETTINGS, min_order_stems: 120, double_price_per_stem: 450, white_every_packs: 7 } })
      .where(eq(s.seasons.id, seasonId));
    const ps = await db
      .insert(s.products)
      .values([
        { name: "Белый классический", tulipType: "classic", color: "white" },
        { name: "Розовый махровый", tulipType: "double", color: "pink" },
      ])
      .returning();
    const [white, dbl] = ps.map((p) => p.id);
    await db.insert(s.stockPlans).values(ps.map((p) => ({ seasonId, productId: p.id, plannedStems: 3000 })));

    const c = (await pub.seasonCurrent())!;
    expect(c.season).toMatchObject({ doublePrice: 450, whiteEvery: 7, stockManyAbove: 2000, prepayments: [20, 30, 40, 50, 60, 70, 80, 90, 100] });
    expect(c.stock.find((x) => x.productId === white)).toMatchObject({ maxPacks: 100 }); // 3 000 stems of 30: no cap on white any more

    const over = await post(order([{ productId: white, packs: 2 }, { productId: dbl, packs: 9 }], "+77015550909"), "10.0.9.9"); // its own phone and address: the hourly limit
    expect(over.status).toBe(400);
    expect((await over.json()).error).toMatch(/1 пачка белых на каждые 7 пачек заказа\. Сейчас белых 2 пач\. из 11, можно 1/);
    // 1 white pack of 10: the classic by the grid (200 ₸), the double 450 ₸
    const r = await (await post(order([{ productId: white, packs: 1 }, { productId: dbl, packs: 9 }], "+77015550909"), "10.0.9.9")).json();
    expect(r.total).toBe(30 * 200 + 270 * 450);
  });

  it("pays by card once an acquirer is on (spec §20): «pay now» books a hold, the link, the webhook → prepaid", async () => {
    const off = await (await post(order([{ productId: pink, packs: 4 }], "+77015550001", { payNow: true }), "10.0.0.9")).json();
    expect((await pub.orderByToken(off.token))!.invoice).toMatchObject({ provider: "kaspi" }); // no acquirer: Tatiana's Kaspi invoice
    expect(await pub.payOrder(off.token)).toEqual({ ok: false, error: "Оплата картой не подключена" });

    vi.stubEnv("PAYMENT_PROVIDER", "fake");
    vi.stubEnv("PAYMENT_WEBHOOK_SECRET", "s3cret");
    vi.stubEnv("PUBLIC_URL", "https://crm.example");
    vi.stubEnv("SITE_URL", "https://example");
    try {
      expect((await pub.seasonCurrent())!.season.onlinePay).toBe(true);
      const { token } = await (await post(order([{ productId: pink, packs: 4 }], "+77015550002", { payNow: true }), "10.0.0.9")).json();
      let view = (await pub.orderByToken(token))!;
      expect(view).toMatchObject({ status: "confirmed", invoice: null, payOnline: view.prepaymentDue });
      expect(await pub.payOrder(token)).toEqual({ ok: true, url: `https://example/o/${token}` });
      view = (await pub.orderByToken(token))!;
      expect(view.invoice).toMatchObject({ provider: "online", amount: view.prepaymentDue });

      const [p] = await db.select().from(s.payments).where(eq(s.payments.method, "online"));
      const { POST: hook } = await import("@/app/webhooks/payments/[secret]/route");
      const call = (secret: string) =>
        hook(new Request("http://crm/webhooks/payments/x", { method: "POST", body: JSON.stringify({ ref: p.invoiceRef, amount: p.amount }) }), {
          params: Promise.resolve({ secret }),
        });
      expect((await call("wrong")).status).toBe(404);
      expect((await call("s3cret")).status).toBe(200);
      view = (await pub.orderByToken(token))!;
      expect(view).toMatchObject({ status: "prepaid", invoice: null, paid: p.amount, payOnline: view.total - p.amount });
      expect(view.events.map((e) => e.type).sort()).toEqual(["created", "paid", "prepaid"]); // one transaction, one timestamp: any order
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("prefill link: contacts by token, 404 after 30 days", async () => {
    await db.insert(s.clients).values({ phone: "+77013333333", name: "Айгуль", company: "Цветы на Абая", source: "import" });
    const r = await pub.createPrefill("+7 701 333 33 33");
    expect(r.ok).toBe(true);
    const url = new URL(r.ok ? r.url : "", "https://site");
    expect(url.searchParams.get("utm_source")).toBe("whatsapp");
    const token = url.searchParams.get("c") ?? "";
    expect(await pub.prefill(token)).toEqual({ client: { name: "Айгуль", company: "Цветы на Абая", phone: "+77013333333" } });
    await db.update(s.conversations).set({ prefillTokenAt: new Date(Date.now() - 31 * 86_400_000) });
    expect(await pub.prefill(token)).toBeNull();
    expect(await pub.prefill("nope")).toBeNull();
  });

  it("records a Botanica lead as a client with a note", async () => {
    expect(await pub.recordLead({ segment: "office", phone: "+77014444444", company: "Acme", message: "офис 120 м²" })).toEqual({ ok: true });
    await pub.recordLead({ segment: "designer", phone: "+77014444444", company: "", message: "" });
    const [c] = await db.select().from(s.clients);
    expect(c).toMatchObject({ company: "Acme", clientType: "other", source: "inbound_message" });
    expect(c.notes.split("\n")).toHaveLength(2);
    expect(c.notes).toContain("офис, Acme, офис 120 м²");
  });
});
