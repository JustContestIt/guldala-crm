// Integration: the client base (add, import, filters) and broadcasts against real Postgres, fake messaging provider
import { asc, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeProvider, type MessagingProvider } from "@/integrations/messaging";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const enabled = !!process.env.TEST_DATABASE_URL;

describe.skipIf(!enabled)("client base and broadcasts", async () => {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const cl = await import("./clients");
  const b = await import("./broadcast");

  beforeEach(async () => {
    await db.execute(sql`truncate clients, seasons, products, orders, order_items, conversations, messages cascade`);
    vi.stubEnv("WAZZUP_TEST_PHONES", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("imports a pasted table: new clients, empty fields filled, Tatiana's data kept, lines without a phone skipped", async () => {
    await db.insert(s.clients).values([
      { phone: "+77010000001", name: "Айгуль", company: "Цветы на Абая", source: "order" },
      { phone: "+77010000002", name: "", source: "inbound_message" },
    ]);
    const text = [
      "Клиенты", // a title
      "+7 701 000 00 01; Другое имя; Другой магазин",
      "87010000002\tЕрлан\tРоза",
      "Дана +7 (701) 000-00-03",
      "8 701 000 00 04, , Тюльпан",
      "Азиз +998 (90) 123-45-67",
      "без телефона",
    ].join("\n");
    expect(await cl.importClients(cl.textTable(text))).toEqual({ ok: true, added: 3, updated: 1, same: 1, skipped: 2, columns: "" });
    const rows = await db.select().from(s.clients).orderBy(asc(s.clients.phone));
    expect(rows.map((r) => [r.phone, r.name, r.company, r.source, r.clientType])).toEqual([
      ["+77010000001", "Айгуль", "Цветы на Абая", "order", "flower_shop"],
      ["+77010000002", "Ерлан", "Роза", "inbound_message", "flower_shop"],
      ["+77010000003", "Дана", null, "import", "new"],
      ["+77010000004", "", "Тюльпан", "import", "new"], // an empty name cell keeps the shop in its column
      ["+998901234567", "Азиз", null, "import", "new"],
    ]);
    expect(await cl.importClients(cl.textTable("просто текст"))).toMatchObject({ ok: false });
  });

  it("imports a sheet by its header row: 1C's «Контрагенты» list and the template, a known «Новый» client gets the type", async () => {
    await db.insert(s.clients).values({ phone: "+77071150155", name: "Жандос", clientType: "new", notes: "писал в WhatsApp", source: "inbound_message" });
    // as in Алиям's list: the phone under «БИН/ИИН», «Телефон» empty, «Физ. лицо» is no CRM type
    const onec = [
      ["Контрагенты"],
      [],
      ["№", "ФИО", "Тип", "БИН/ИИН", "Телефон", "Адрес"],
      ["Клиент", "", "", "", "", ""],
      ["1", "Юлия 2010", "Физ. лицо", "87764944045", "", ""],
      ["2", "Жандос", "Физ. лицо", "+77071150155", "", ""],
      ["22", "Катя Преорчук", "Физ. лицо", "123456789456", "", ""], // an ИИН, no phone
    ];
    expect(await cl.importClients(onec)).toEqual({
      ok: true,
      added: 1,
      updated: 0,
      same: 1,
      skipped: 3,
      columns: "Колонки: ФИО → Имя, Тип, Телефон; не взяли: №, БИН/ИИН, Адрес",
    });
    const template = [
      ["Телефон", "Имя", "Магазин / компания", "Тип", "Email", "Заметки"],
      ["+7 707 115 01 55", "Другое имя", "Цветы Жандоса", "цветочный магазин", "Zh@Mail.kz", "берёт к 8 марта"],
      ["77010000005", "Ерлан", "", "Посредник", "не почта", ""],
    ];
    expect(await cl.importClients(template)).toMatchObject({ ok: true, added: 1, updated: 1, same: 0, skipped: 0 });
    const rows = await db.select().from(s.clients).orderBy(asc(s.clients.phone));
    expect(rows.map((r) => [r.phone, r.name, r.company, r.clientType, r.email, r.notes])).toEqual([
      ["+77010000005", "Ерлан", null, "reseller", null, ""],
      ["+77071150155", "Жандос", "Цветы Жандоса", "flower_shop", "zh@mail.kz", "писал в WhatsApp"], // only the empty fields and the type
      ["+77764944045", "Юлия 2010", null, "new", null, ""],
    ]);
  });

  it("adds a client by hand once per phone", async () => {
    const r = await cl.createClient({ phone: "8 701 000 00 09", name: "Ерлан", company: "", clientType: "reseller", notes: "" });
    expect(r.ok).toBe(true);
    const again = await cl.createClient({ phone: "+77010000009", name: "Другой", company: "", clientType: "flower_shop", notes: "" });
    expect(again).toEqual({ ok: false, error: "Клиент с этим телефоном уже есть", id: r.ok ? r.id : "" });
    const [row] = await db.select().from(s.clients);
    expect(row).toMatchObject({ name: "Ерлан", clientType: "reseller", source: "manual", company: null });
  });

  it("filters the base by season orders and type, with orders and money per client", async () => {
    const [season] = await db
      .insert(s.seasons)
      .values({ name: "Тюльпаны 2027", ordersOpenFrom: "2026-10-20", peakDate: "2027-03-08", pickupFrom: "2027-03-01", pickupTo: "2027-03-08", status: "open", settings: DEFAULT_SETTINGS })
      .returning();
    const [a, c, d] = await db
      .insert(s.clients)
      .values([
        { phone: "+77010000001", name: "A", source: "order" },
        { phone: "+77010000002", name: "B", clientType: "reseller", source: "import" },
        { phone: "+77010000003", name: "C", source: "order" },
      ])
      .returning()
      .then((x) => [x[0], x[1], x[2]]);
    let n = 0;
    const order = (clientId: string, status: (typeof s.orders.$inferInsert)["status"], total: number) =>
      db.insert(s.orders).values({ number: `T-${++n}`, seasonId: season.id, clientId, status, createdBy: "operator", prepaymentPct: 40, subtotal: total, total });
    await order(a.id, "confirmed", 24_000);
    await order(a.id, "issued", 6_000);
    await order(d.id, "cancelled", 9_000); // a cancelled order is no order

    const all = await cl.clientList({ q: "" });
    expect(all.map((r) => [r.name, r.orders, r.spent])).toEqual([
      ["A", 2, 30_000],
      ["B", 0, 0],
      ["C", 0, 0],
    ]);
    expect((await cl.clientList({ q: "", seg: "season", seasonId: season.id })).map((r) => r.name)).toEqual(["A"]);
    expect((await cl.clientList({ q: "", seg: "none" })).map((r) => r.name)).toEqual(["B", "C"]);
    expect((await cl.clientList({ q: "", type: "reseller" })).map((r) => r.id)).toEqual([c.id]);
    const sheet = (await import("@/tests/xlsx")).unzip(cl.clientsXlsx(all)).get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain(`<t xml:space="preserve">+7 701 000 00 01</t></is></c><c r="B2" t="inlineStr" s="2"><is><t xml:space="preserve">A</t></is></c><c r="C2" s="2"/>`);
    expect(sheet).toMatch(/<t xml:space="preserve">Цветочный магазин<\/t><\/is><\/c><c r="E2" s="3"><v>2<\/v><\/c><c r="F2" s="4"><v>30000<\/v>/);
  });

  it("sends a broadcast one by one with each client's name, and stops what is still queued", async () => {
    const [a, c] = await db
      .insert(s.clients)
      .values([
        { phone: "+77010000001", name: "Айгуль", company: "Цветы на Абая", source: "order" },
        { phone: "+77010000002", name: "", source: "inbound_message" },
      ])
      .returning();
    const sent: string[] = [];
    const provider: MessagingProvider = { ...fakeProvider, send: async (m) => (sent.push(`${m.chatId}: ${m.text}`), { messageId: `w-${sent.length}` }) };
    let pauses = 0;

    const r = await b.startBroadcast("Здравствуйте, {имя}! Открыли приём заказов.", [a.id, c.id, a.id]);
    expect(r).toMatchObject({ ok: true, count: 2 });
    if (!r.ok) return;
    await b.runBroadcast(r.key, provider, async () => void pauses++);
    // by name as in the list: the nameless client sorts by phone, before «Цветы на Абая»
    expect(sent).toEqual(["77010000002: Здравствуйте! Открыли приём заказов.", "77010000001: Здравствуйте, Айгуль! Открыли приём заказов."]);
    expect(pauses).toBe(2);
    const [row] = await b.broadcastList();
    expect(row).toMatchObject({ key: r.key, total: 2, sent: 2, delivered: 0, queued: 0, failed: 0, running: false });
    const out = await db.select().from(s.messages).where(eq(s.messages.templateKey, r.key));
    expect(out.map((m) => [m.author, m.status])).toEqual([
      ["operator", "sent"],
      ["operator", "sent"],
    ]);

    // the test whitelist refuses others: «не ушло», and no pause for a send that never left
    vi.stubEnv("WAZZUP_TEST_PHONES", "+77010000001");
    const r2 = await b.startBroadcast("Второе", [a.id, c.id]);
    if (!r2.ok) throw new Error(r2.error);
    pauses = 0;
    const { messaging } = await import("@/integrations/messaging");
    await b.runBroadcast(r2.key, messaging(), async () => void pauses++);
    expect(pauses).toBe(1);
    expect((await b.broadcastFailures(r2.key)).map((f) => f.phone)).toEqual(["+77010000002"]);

    const r3 = await b.startBroadcast("Третье", [a.id, c.id]);
    if (!r3.ok) throw new Error(r3.error);
    expect(await b.stopBroadcast(r3.key)).toEqual({ ok: true, removed: 2 });
    expect(await db.select().from(s.messages).where(eq(s.messages.templateKey, r3.key))).toEqual([]);
    expect(await b.startBroadcast("  ", [a.id])).toMatchObject({ ok: false });
    expect(await b.startBroadcast("Текст", [])).toMatchObject({ ok: false });

    // a day limit: 3 went out today, the failed send and the stopped broadcast don't count
    const left = b.DAY_LIMIT - 3;
    expect(await b.leftToday()).toBe(left);
    const tooMany = Array.from({ length: left + 1 }, () => crypto.randomUUID());
    expect(await b.startBroadcast("Текст", tooMany)).toMatchObject({ ok: false, error: expect.stringContaining(`ещё ${left}`) });
  });
});
