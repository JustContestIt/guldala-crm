// Integration: the order confirmation by e-mail (review 09.11.2026, К23, С9, С10) against real Postgres, test-mode mail
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { almatyDay } from "@/lib/format";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const enabled = !!process.env.TEST_DATABASE_URL;

describe.skipIf(!enabled)("order confirmation by e-mail", async () => {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const pub = await import("./public");
  const o = await import("./orders");
  const { sendConfirmation, sendReminders, sendPickupReminders, sendBalanceReminders, sendExpiredNotices } = await import("./confirmations");

  let actor: { id: string; role: "owner" };
  let pink: string;

  const site = (payNow: boolean, email = "Shop@Mail.kz", phone = "+77011111111") =>
    pub.createSiteOrder({
      items: [{ productId: pink, packs: 4 }], // 120 stems
      prepaymentPct: 40,
      payNow,
      pickupDate: "2027-03-06",
      pickupSlot: "08:00–12:00",
      pickupMethod: "self",
      storage: false,
      client: { company: "Цветы на Абая", name: "Айгуль", phone, email, legalType: "ip", bin: "", orgName: "" },
      comment: "",
      prefillToken: "",
    });
  const placed = async (r: Awaited<ReturnType<typeof site>>) => {
    if (!r.ok) throw new Error(r.error);
    return (await db.select().from(s.orders).where(eq(s.orders.number, r.orderNumber)))[0];
  };
  const mails = async (orderId: string) =>
    (await db.select().from(s.orderEvents).where(eq(s.orderEvents.orderId, orderId)).orderBy(s.orderEvents.createdAt)).filter((e) => e.payload.template === "mail");
  const statusOf = async (id: string) => (await db.select().from(s.orders).where(eq(s.orders.id, id)))[0].status;
  // what the CRM itself wrote to the client's WhatsApp, oldest first
  const told = async () =>
    (await db.select().from(s.messages).where(eq(s.messages.author, "system")).orderBy(s.messages.createdAt)).map((m) => [m.templateKey, m.text] as const);

  beforeEach(async () => {
    vi.stubEnv("SMTP_HOST", ""); // test mode whatever the local .env says
    vi.stubEnv("MAIL_TEST_TO", "");
    vi.stubEnv("WAZZUP_API_TOKEN", "");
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
        settings: { ...DEFAULT_SETTINGS, min_order_stems: 120, price_lock_on: "confirmed" },
      })
      .returning();
    [{ id: pink }] = await db.insert(s.products).values({ name: "Розовый классический", tulipType: "classic", color: "pink" }).returning();
    await db.insert(s.stockPlans).values({ seasonId: season.id, productId: pink, plannedStems: 3000 });
    // one price for any prepayment; 100 % far enough ahead takes the season's 10 % off (review 12.11.2026, Ц1–Ц2)
    await db.insert(s.priceRules).values([
      { seasonId: season.id, dateFrom: "2026-01-01", dateTo: "2027-03-08", minStems: 120, pricePerStem: 200 },
    ]);
  });

  it("«Оплатить предоплату» on the site: «Бронь» awaiting the invoice and a letter; «Оплачено» → «Предоплачен» and a second one", async () => {
    const row = await placed(await site(true));
    expect(row.status).toBe("confirmed");
    const [pay] = await db.select().from(s.payments).where(eq(s.payments.orderId, row.id));
    expect(pay).toMatchObject({ status: "pending", method: "kaspi_invoice", amount: 9_600 });
    expect((await pub.orderByToken(row.publicToken))!).toMatchObject({ invoice: { amount: 9_600 } });
    expect((await mails(row.id)).map((e) => [e.type, e.payload.to, e.payload.provider])).toEqual([["message_sent", "shop@mail.kz", "fake"]]);

    const paid = await o.markInvoicePaid(pay.id, actor);
    expect(paid.ok).toBe(true);
    expect(await statusOf(row.id)).toBe("prepaid");
    expect(await mails(row.id)).toHaveLength(2);
  });

  it("a booking without prepayment: the request gets a letter, the confirmed booking another, with the client's own %", async () => {
    const row = await placed(await site(false));
    expect(row.status).toBe("new");
    expect(await mails(row.id)).toHaveLength(1);

    expect((await o.confirmOrder(row.id, actor)).ok).toBe(true);
    expect(await mails(row.id)).toHaveLength(2);
    const page = (await pub.orderByToken(row.publicToken))!;
    expect(page).toMatchObject({ invoice: null, prepaymentPct: 40, total: 24_000, prepaymentDue: 9_600 });
  });

  it("the manager's invoice (10.12.2026): WhatsApp after the request, the confirmed booking, the invoice issued and the money in", async () => {
    const row = await placed(await site(false));
    expect((await told()).map(([k, t]) => [k, /\*Заказ .* принят\*[^]*Готовы внести предоплату\?/.test(t)])).toEqual([["booking", true]]);

    expect((await o.confirmOrder(row.id, actor)).ok).toBe(true);
    expect((await told())[1][1]).toMatch(/Бронь до [^]*внесите предоплату 40 % — \*9\s600\s₸\*[^]*Готовы внести предоплату\?/);

    // the client said «готов» to the bot: a mark for the manager, gone once the invoice is recorded
    expect(await o.markPayReady(row.id)).toMatchObject({ ok: true, status: "confirmed", due: 9_600, invoice: 0 });
    const marked = (await db.select().from(s.orders).where(eq(s.orders.id, row.id)))[0];
    expect(marked.payReadyAt).not.toBeNull();
    expect((await o.orderList({ seasonId: marked.seasonId, statuses: [], q: "" }))[0].payReadyAt).not.toBeNull();

    const invoice = await o.recordPayment(row.id, { amount: 9_600, method: "kaspi_invoice", paid: false, invoiceRef: "", note: "" }, actor);
    expect(invoice).toMatchObject({ ok: true, invoiced: true });
    expect((await told())[2][1]).toMatch(/Счёт Kaspi на \*9\s600\s₸\* \(предоплата 40 %\) выставлен на номер/);
    expect((await db.select().from(s.orders).where(eq(s.orders.id, row.id)))[0].payReadyAt).toBeNull();
    expect(await o.markPayReady(row.id)).toMatchObject({ ok: true, invoice: 9_600 }); // an invoice is already out: nothing to mark
    expect((await db.select().from(s.orders).where(eq(s.orders.id, row.id)))[0].payReadyAt).toBeNull();

    const [pay] = await db.select().from(s.payments).where(eq(s.payments.orderId, row.id));
    expect((await o.markInvoicePaid(pay.id, actor)).ok).toBe(true);
    expect(await statusOf(row.id)).toBe("prepaid");
    const all = await told();
    expect(all).toHaveLength(4);
    expect(all[3][1]).toMatch(/Предоплата 40 %: \*9\s600\s₸\*, получена\.\nОстаток: \*14\s400\s₸\*, при выдаче/);
    expect((await o.markPayReady(row.id)).ok).toBe(false); // nothing is awaited any more
  });

  it("reminds once in the last day of a booking, in the daytime only", async () => {
    const soon = await placed(await site(false));
    const far = await placed(await site(false, "", "+77012222222"));
    for (const r of [soon, far]) expect((await o.confirmOrder(r.id, actor)).ok).toBe(true);
    const noon = new Date();
    noon.setUTCHours(7, 0, 0, 0); // 12:00 in Almaty
    const night = new Date(noon.getTime() + 17 * 3_600_000); // 05:00 the next day
    await db.update(s.orders).set({ holdUntil: new Date(noon.getTime() + 40 * 3_600_000) }).where(eq(s.orders.id, soon.id)); // ends the day after at 04:00
    await db.update(s.orders).set({ holdUntil: new Date(noon.getTime() + 72 * 3_600_000) }).where(eq(s.orders.id, far.id));
    const reminders = async () => (await told()).filter(([k]) => k === "payment_reminder");

    expect(await sendReminders(noon)).toBe(0); // more than a day left
    expect(await sendReminders(night)).toBe(0); // the last day began, but it is night
    const morning = new Date(noon.getTime() + 21 * 3_600_000); // 09:00 the next day
    expect(await sendReminders(morning)).toBe(1);
    expect(await sendReminders(new Date(morning.getTime() + 600_000))).toBe(0); // told already
    const sent = await reminders();
    expect(sent).toHaveLength(1);
    expect(sent[0][1]).toMatch(new RegExp(`^Напоминаем по заказу ${soon.number}: бронь держится до [^]*Предоплата 9\\s600\\s₸`));
  });

  it("the day before pickup, the rest before the season's day: once each; nothing on «На выдаче»", async () => {
    // days around today in Almaty: the journal of messages is written with the real time
    const day = (n: number) => almatyDay(new Date(Date.now() + n * 86_400_000));
    const at = (n: number, hhmm: string) => new Date(`${day(n)}T${hhmm}:00+05:00`);
    const paid = await placed(await site(false));
    const owes = await placed(await site(false, "", "+77012222222"));
    for (const r of [paid, owes]) {
      expect((await o.confirmOrder(r.id, actor)).ok).toBe(true);
      expect((await o.recordPayment(r.id, { amount: 9_600, method: "cash", paid: true, invoiceRef: "", note: "" }, actor)).ok).toBe(true);
    }
    expect((await o.recordPayment(paid.id, { amount: 14_400, method: "cash", paid: true, invoiceRef: "", note: "" }, actor)).ok).toBe(true);
    const before = (await told()).length;
    const kinds = async () => (await told()).slice(before).map(([k]) => k);
    // both are picked up tomorrow and were made long before
    await db.update(s.orders).set({ pickupDate: day(1), createdAt: new Date(Date.now() - 30 * 86_400_000) });

    expect(await sendPickupReminders(at(0, "09:50"))).toBe(0); // too early in the day
    expect(await sendPickupReminders(at(-1, "12:00"))).toBe(0); // two days ahead
    expect(await sendPickupReminders(at(0, "10:00"))).toBe(2);
    expect(await sendPickupReminders(at(0, "10:10"))).toBe(0); // told already
    const pickup = (await told()).filter(([k]) => k === "pickup_reminder");
    expect(pickup.map(([, t]) => t.split("\n")[0]).sort()).toEqual([`*Завтра выдача заказа ${owes.number}*`, `*Завтра выдача заказа ${paid.number}*`].sort());

    // picked up in 5 days; no day for the rest in the season: nothing. With one in 2 days: from 3 days before it, in the
    // 10 o'clock hour, only to who owes
    await db.update(s.orders).set({ pickupDate: day(5) });
    expect(await sendBalanceReminders(at(0, "10:05"))).toBe(0);
    await db.update(s.seasons).set({ settings: { ...DEFAULT_SETTINGS, min_order_stems: 120, price_lock_on: "confirmed", balance_due_date: day(2) } });
    expect(await sendBalanceReminders(at(-2, "10:05"))).toBe(0); // four days before
    expect(await sendBalanceReminders(at(0, "11:05"))).toBe(0); // past the hour
    expect(await sendBalanceReminders(at(0, "10:05"))).toBe(1);
    expect(await sendBalanceReminders(at(1, "10:05"))).toBe(0); // once per order
    const [, rest] = (await told()).find(([k]) => k === "balance_reminder")!;
    expect(rest).toMatch(new RegExp(`^Напоминаем по заказу ${owes.number}: остаток оплаты \\*14\\s400\\s₸\\*, до \\d\\d\\.\\d\\d\\.\\d{4}, не позже`));

    expect((await o.markReady(paid.id, actor)).ok).toBe(true);
    expect((await o.markReady(paid.id, actor)).ok).toBe(false); // already there
    expect(await kinds()).toEqual(["pickup_reminder", "pickup_reminder", "balance_reminder"]); // the client is at the counter: no message
  });

  it("a part of the prepayment is in: reminded of the rest without «бронь до», never «Бронь снята» (30.12.2026)", async () => {
    const row = await placed(await site(false));
    expect((await o.confirmOrder(row.id, actor)).ok).toBe(true);
    expect((await o.recordPayment(row.id, { amount: 5_000, method: "cash", paid: true, invoiceRef: "", note: "" }, actor)).ok).toBe(true);
    const at = (h: number) => new Date(`${almatyDay(new Date())}T${String(h).padStart(2, "0")}:30:00+05:00`);
    await db.update(s.orders).set({ holdUntil: new Date(at(12).getTime() + 3_600_000) });
    expect(await sendReminders(at(12))).toBe(1);
    expect((await told()).at(-1)![1]).toMatch(/^Напоминаем по заказу \S+: получили 5\s000\s₸, цветы отложены за вами, до полной предоплаты осталось 4\s600\s₸\. Предоплата/);
    await db.update(s.orders).set({ holdUntil: new Date(Date.now() - 3_600_000) });
    expect(await sendExpiredNotices(at(12))).toBe(0);
    expect(await statusOf(row.id)).toBe("confirmed");
  });

  it("«Бронь снята» once after a booking runs out, in the daytime, within a day; not to who booked again", async () => {
    const at = (h: number) => new Date(`${almatyDay(new Date())}T${String(h).padStart(2, "0")}:30:00+05:00`);
    const gone = await placed(await site(false));
    const again = await placed(await site(false, "", "+77012222222"));
    for (const r of [gone, again]) expect((await o.confirmOrder(r.id, actor)).ok).toBe(true);
    // both ran out an hour ago; the second client then booked anew
    await db.update(s.orders).set({ holdUntil: new Date(Date.now() - 3_600_000) });
    await o.expireHolds();
    expect((await o.confirmOrder((await placed(await site(false, "", "+77012222222"))).id, actor)).ok).toBe(true);

    expect(await sendExpiredNotices(at(8))).toBe(0); // night and early morning: quiet
    expect(await sendExpiredNotices(at(12))).toBe(1);
    expect(await sendExpiredNotices(at(13))).toBe(0); // once
    const [, text] = (await told()).find(([k]) => k === "hold_expired")!;
    expect(text).toMatch(new RegExp(`^Бронь по заказу ${gone.number} закончилась: [^]*Хотите забронировать снова\\? Напишите сюда`));
    expect(await statusOf(again.id)).toBe("expired");
  });

  it("no e-mail: nothing goes, and «Отправить ещё раз» says why", async () => {
    const row = await placed(await site(false, ""));
    expect((await o.confirmOrder(row.id, actor)).ok).toBe(true);
    expect(await mails(row.id)).toHaveLength(0);
    expect(await sendConfirmation(row.id, actor)).toMatchObject({ ok: false, error: expect.stringContaining("нет почты") });
  });

  it("«Отправить ещё раз» sends again; MAIL_TEST_TO keeps other addresses unsent and the journal says so", async () => {
    const row = await placed(await site(true));
    expect(await sendConfirmation(row.id, actor)).toMatchObject({ ok: true, to: "shop@mail.kz" });
    vi.stubEnv("MAIL_TEST_TO", "nikita@example.com");
    expect((await sendConfirmation(row.id, actor)).ok).toBe(false);
    expect((await mails(row.id)).map((e) => e.type)).toEqual(["message_sent", "message_sent", "notification"]);
  });
});
