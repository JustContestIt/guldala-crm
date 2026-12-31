// Integration: the WhatsApp assistant against real Postgres with a scripted fake model — no network
import { asc, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeProvider, type MessagingProvider } from "@/integrations/messaging";
import type { Model, ModelRequest } from "@/integrations/openai";
import { handleWebhook } from "@/integrations/wazzup";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { addDays, almatyDay } from "@/lib/format";
import { BOT_GREETING, BOT_GREETING_KZ } from "@/lib/templates";

const enabled = !!process.env.TEST_DATABASE_URL;
const CH = "channel-test";
const PHONE = "77018884446";

type Step = string | { name: string; args: object }[];

// Each model call takes the next step: text is the answer, a list is tool calls. `asked` keeps every request.
function script(...steps: Step[]) {
  const asked: ModelRequest[] = [];
  const model: Model = async (req) => {
    asked.push(structuredClone(req));
    const step = steps[asked.length - 1] ?? "";
    if (typeof step === "string") return { text: step, calls: [], items: [] };
    const calls = step.map((c, i) => ({ callId: `call-${asked.length}-${i}`, name: c.name, arguments: JSON.stringify(c.args) }));
    return { text: "", calls, items: calls.map((c) => ({ type: "function_call" as const, call_id: c.callId, name: c.name, arguments: c.arguments })) };
  };
  // what the tools of step N (1-based) answered, as the model saw it on the next request
  const outputs = (step: number) =>
    asked[step].input.flatMap((i) =>
      "type" in i && i.type === "function_call_output" && i.call_id?.startsWith(`call-${step}-`) && typeof i.output === "string" ? [JSON.parse(i.output)] : [],
    );
  return { model, asked, outputs };
}

const order = (extra: object = {}) => ({
  items: [{ product: "Розовый классический", packs: 4 }],
  prepaymentPct: 40,
  pickupDate: "2027-03-06",
  pickupTime: "10:00",
  pickupMethod: "self_pickup",
  storage: true, // the fridge is gone (review 09.11.2026, С2): a model that still asks for it gets an order without it
  legalType: "person",
  orgName: null,
  comment: "Сорта: Strong Love",
  ...extra,
});

describe.skipIf(!enabled)("WhatsApp assistant", async () => {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { receiveWebhook } = await import("./messages");
  const { assistantSettings, followUps, replyTo, runLog, saveAssistantSettings, waitingClients } = await import("./assistant");
  const { saveState } = await import("./settings");

  const sent: string[] = [];
  const provider: MessagingProvider = { ...fakeProvider, send: async (m) => (sent.push(m.text), { messageId: `w-out-${sent.length}` }) };
  let seq = 0;
  // the client writes; the webhook path stores it and the assistant answers what is new
  async function say(text: string, model: Model) {
    const fresh = await receiveWebhook(handleWebhook({ messages: [{ messageId: `w-in-${++seq}`, channelId: CH, chatType: "whatsapp", chatId: PHONE, type: "text", text }] }));
    for (const m of fresh) await replyTo(m, { model, provider, settleMs: 0 });
    return fresh;
  }
  const setMode = (mode: "off" | "draft" | "auto") => saveState("assistant", { mode, model: "test-model", effort: "" });
  const conversation = async () => (await db.select().from(s.conversations))[0];

  beforeEach(async () => {
    await db.execute(
      sql`truncate users, clients, seasons, products, price_rules, stock_plans, stock_adjustments, orders, order_items, payments, order_events, conversations, messages, app_state, journal cascade`,
    );
    vi.stubEnv("OPENAI_API_KEY", "test");
    vi.stubEnv("WAZZUP_CHANNEL_ID", CH);
    vi.stubEnv("WAZZUP_TEST_PHONES", "");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    sent.length = 0;
    const [season] = await db
      .insert(s.seasons)
      .values({
        name: "Тюльпаны 2027",
        ordersOpenFrom: "2026-01-01",
        peakDate: "2027-03-08",
        pickupFrom: "2027-03-01",
        pickupTo: "2027-03-08",
        status: "open",
        settings: { ...DEFAULT_SETTINGS, min_order_stems: 120, peak_hours_from: "2027-03-05" },
      })
      .returning();
    const ps = await db
      .insert(s.products)
      .values([
        { name: "Красный классический", tulipType: "classic", color: "red" },
        { name: "Розовый классический", tulipType: "classic", color: "pink" },
      ])
      .returning();
    await db.insert(s.stockPlans).values(ps.map((p) => ({ seasonId: season.id, productId: p.id, plannedStems: 3000 })));
    await db.insert(s.priceRules).values([
      { seasonId: season.id, dateFrom: "2026-01-01", dateTo: "2027-01-31", minStems: 120, pricePerStem: 200 },
      { seasonId: season.id, dateFrom: "2026-01-01", dateTo: "2027-01-31", minStems: 1_000, pricePerStem: 150 },
      { seasonId: season.id, dateFrom: "2027-02-01", dateTo: "2027-03-08", minStems: 120, pricePerStem: 250 },
    ]);
    await setMode("auto");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("opens only the first answer in a chat with the greeting, word for word; a lone hello gets the greeting alone", async () => {
    const m = script("Есть, красных много.", "30 штук.");
    await say("Есть красные?", m.model);
    await say("Сколько в пачке?", m.model);
    expect(sent).toEqual([`${BOT_GREETING}\n\nЕсть, красных много.`, "30 штук."]);
    expect(m.asked[0].input[0]).toMatchObject({ content: expect.stringContaining("Не здоровайся") });
    expect(m.asked[1].input[0]).not.toMatchObject({ content: expect.stringContaining("Не здоровайся") });

    await db.execute(sql`truncate conversations, messages cascade`);
    sent.length = 0;
    await say("Здравствуйте", script("").model);
    expect(sent).toEqual([BOT_GREETING]);
  });

  it("«а скидка будет?» → handoff: a note, «Ждут менеджера», a Telegram alert; the bot keeps answering until the manager writes", async () => {
    const m = script([{ name: "handoff", args: { reason: "спрашивает про скидку" } }], "Ваш вопрос передан менеджеру Гульзире — она вам ответит.");
    await say("а скидка будет?", m.model);
    expect(sent).toEqual([`${BOT_GREETING}\n\nВаш вопрос передан менеджеру Гульзире — она вам ответит.`]);
    expect(m.outputs(1)[0].done).toContain("На другие вопросы клиента отвечай сам");
    expect((await conversation()).assistantMutedAt).toBeNull();
    const [client] = await db.select().from(s.clients);
    expect(client.notes).toMatch(/бот передал менеджеру: спрашивает про скидку$/);
    const { setAssistantMuted, waitingManager } = await import("./messages");
    expect(await waitingManager()).toMatchObject([{ id: client.id, reason: "спрашивает про скидку" }]);
    // no Telegram token here: nothing is sent, the journal says why and keeps the alert's text
    const [alert] = await db.select().from(s.journal).where(eq(s.journal.source, "telegram"));
    expect(alert).toMatchObject({ action: "Бот передал чат", ok: false, result: expect.stringContaining("Telegram не подключён") });
    expect(alert.result).toContain("Вопрос: спрашивает про скидку");
    const [reply] = await db.select().from(s.messages).where(eq(s.messages.author, "assistant"));
    expect(reply).toMatchObject({ status: "sent", direction: "out" });

    // the client asks something else while waiting: the bot answers it and knows the discount is the manager's (Алиям 15.12.2026)
    const next = script("Выдача с 24 февраля по 31 марта.");
    await say("В какие дни выдача?", next.model);
    expect(next.asked[0].input[0]).toMatchObject({ content: expect.stringContaining("Раньше ты передал менеджеру вопрос клиента (спрашивает про скидку)") });
    expect(sent.at(-1)).toBe("Выдача с 24 февраля по 31 марта.");
    expect(await waitingManager()).toHaveLength(1); // still hers

    // the manager answers from the phone: the chat leaves «Ждут менеджера» and the bot goes quiet
    await receiveWebhook(handleWebhook({ messages: [{ messageId: "w-echo", channelId: CH, chatType: "whatsapp", chatId: PHONE, type: "text", text: "Добрый день!", isEcho: true }] }));
    expect(await waitingManager()).toEqual([]);
    expect((await conversation()).assistantMutedAt).not.toBeNull();
    const log = vi.spyOn(console, "log");
    const quiet = script("—");
    await say("алло?", quiet.model); // muted: no model call, no answer — and the log says why
    expect(quiet.asked).toHaveLength(0);
    expect(log.mock.calls.flat().join(" ")).toContain("[assistant] no answer: чат выключен");
    log.mockRestore();

    // turned back on: still told the old question is the manager's
    await setAssistantMuted((await conversation()).id, false);
    const back = script("Белых мало.");
    await say("А белые есть?", back.model);
    expect(back.asked[0].input[0]).toMatchObject({ content: expect.stringContaining("второй раз его не передавай") });
    expect(sent.at(-1)).toBe("Белых мало.");
  });

  it("greets again on a new Almaty day, by name; a Kazakh writer gets the Kazakh greeting", async () => {
    await say("Есть красные?", script([{ name: "update_client", args: { name: "Айгуль", company: null } }], "Красных много.").model);
    await db.update(s.messages).set({ createdAt: new Date(Date.now() - 86_400_000) }); // that was yesterday
    const m = script("Белых мало.");
    await say("А белые?", m.model);
    expect(sent.at(-1)).toBe("Здравствуйте, Айгуль!\n\nБелых мало.");
    expect(m.asked[0].input[0]).toMatchObject({ content: expect.stringContaining("Сегодня ты ещё не писал клиенту") });
    await say("А розовые?", script("Розовых много.").model);
    expect(sent.at(-1)).toBe("Розовых много."); // once a day
    await db.update(s.messages).set({ createdAt: new Date(Date.now() - 86_400_000) });
    await say("Здравствуйте", script("").model);
    expect(sent.at(-1)).toBe("Розовых много."); // a new day's hello alone is not sent

    await db.execute(sql`truncate conversations, messages cascade`);
    await say("Сәлеметсіз бе! Қызғалдақ бағасы қанша?", script("Бағасы — 200 ₸.").model);
    expect(sent.at(-1)).toBe(`${BOT_GREETING_KZ}\n\nБағасы — 200 ₸.`);
  });

  it("«подумаю» → follow_up: the bot writes once on the agreed day in working hours, not when the client wrote first or the chat is muted", async () => {
    const day2 = addDays(almatyDay(new Date()), 2);
    const past = script([{ name: "follow_up", args: { date: "2020-01-01", note: "x" } }], "Хорошо.");
    await say("подумаю", past.model);
    expect(past.outputs(1)[0].error).toMatch(/с завтрашнего дня/);
    const plan = script([{ name: "follow_up", args: { date: day2, note: "думает про 20 пачек красных к 6 марта" } }], "Хорошо, напишу вам послезавтра.");
    await say("подумаю, отвечу послезавтра", plan.model);
    expect(plan.outputs(1)[0].done).toMatch(/Напишешь клиенту/);
    expect((await conversation())).toMatchObject({ followUpAt: new Date(`${day2}T11:00:00+05:00`), followUpNote: "думает про 20 пачек красных к 6 марта" });

    const at = (h: number) => new Date(`${day2}T${String(h).padStart(2, "0")}:30:00+05:00`);
    const later = script("Добрый день! Удалось подумать над заказом?");
    expect(await followUps(at(9), { model: later.model, provider })).toBe(0); // before working hours: waits
    expect(await followUps(at(11), { model: later.model, provider })).toBe(1);
    expect(sent.at(-1)).toBe("Добрый день! Удалось подумать над заказом?");
    expect(later.asked[0].input[0]).toMatchObject({ content: expect.stringContaining("думает про 20 пачек красных") });
    expect(later.asked[0].tools.map((t) => t.name)).not.toContain("follow_up"); // one per pause
    expect((await conversation()).followUpAt).toBeNull();
    expect(await followUps(at(12), { model: later.model, provider })).toBe(0);

    // the client writes before the day: the plan is dropped; a muted chat loses it without a word
    await say("подумаю", script([{ name: "follow_up", args: { date: null, note: "подумает" } }], "Хорошо.").model);
    expect((await conversation()).followUpAt).not.toBeNull();
    await say("ок, давайте 10 пачек", script("Какие цвета?").model);
    expect((await conversation()).followUpAt).toBeNull();
    await say("подумаю", script([{ name: "follow_up", args: { date: null, note: "подумает" } }], "Хорошо.").model);
    await db.update(s.conversations).set({ assistantMutedAt: new Date() });
    const quiet = script("—");
    expect(await followUps(new Date(`${addDays(almatyDay(new Date()), 3)}T12:00:00+05:00`), { model: quiet.model, provider })).toBe(0);
    expect(quiet.asked).toHaveLength(0);
    expect((await conversation()).followUpAt).toBeNull();
  });

  it("journals every run: the tools with arguments and answers, the reasoning, why it kept quiet, the error", async () => {
    const m = script([{ name: "stock_and_prices", args: {} }], "Красных много.");
    const thinking: Model = async (req) => ({ ...(await m.model(req)), reasoning: "The client asks about stock", usage: { in: 900, cached: 800, out: 20 } });
    const [asked] = await say("есть красные?", thinking);
    const [run] = await runLog({});
    expect(run.run).toMatchObject({ messageId: asked.id, outcome: "sent", reason: "", mode: "auto", model: "test-model", rules: expect.stringMatching(/^[0-9a-f]{8}$/) });
    expect(run.run.steps).toHaveLength(2);
    expect(run.run.steps[0]).toMatchObject({ reasoning: "The client asks about stock", usage: { in: 900, cached: 800, out: 20 }, calls: [{ name: "stock_and_prices", args: "{}", result: { saleOpen: true } }] });
    expect(run.run.steps[1]).toMatchObject({ text: "Красных много.", calls: [] });
    expect(run).toMatchObject({ phone: `+${PHONE}` });

    await setMode("draft");
    await say("а белые?", script("Белых мало.").model);
    expect((await runLog({}))[0].run).toMatchObject({ outcome: "draft" });

    const failing: Model = async () => {
      throw new Error("429 You exceeded your current quota");
    };
    await say("ау", failing);
    const [err] = await runLog({ only: "error" });
    expect(err.run).toMatchObject({ outcome: "error", reason: "429 You exceeded your current quota", steps: [] });

    await setMode("auto");
    await say("позовите менеджера", script([{ name: "handoff", args: { reason: "просит менеджера" } }], "Ваш вопрос передан менеджеру.").model);
    const { setAssistantMuted } = await import("./messages");
    await setAssistantMuted((await conversation()).id, true);
    await say("алло?", script("—").model);
    const [quiet] = await runLog({ only: "silent" });
    expect(quiet.run).toMatchObject({ outcome: "silent", reason: "чат выключен" });
    expect((await runLog({ only: "handoff" })).map((r) => r.run.steps[0].calls[0].result)).toEqual([{ done: expect.stringContaining("Вопрос передан менеджеру Гульзире") }]);
    expect(await runLog({ clientId: (await conversation()).clientId })).toHaveLength(5);
  });

  it("a variety by its catalog number: «09 Розовый классический», or «09» alone (15.12.2026)", async () => {
    await db.update(s.products).set({ number: 9 }).where(eq(s.products.name, "Розовый классический"));
    const m = script(
      [{ name: "stock_and_prices", args: {} }],
      [{ name: "calculate", args: { items: [{ product: "09", packs: 4 }, { product: "09 розовый классический", packs: 1 }], prepaymentPct: 40, pickupDate: null } }],
      "Посчитал.",
    );
    await say("09 — 5 пачек", m.model);
    expect(m.outputs(1)[0].products.map((p: { product: string }) => p.product)).toContain("09 Розовый классический");
    expect(m.outputs(2)[0].lines.map((l: { product: string; packs: number }) => [l.product, l.packs])).toEqual([
      ["09 Розовый классический", 4],
      ["09 Розовый классический", 1],
    ]);
  });

  it("«сколько красных?» → stock in words, never in numbers", async () => {
    const m = script([{ name: "stock_and_prices", args: {} }], "Красных много.");
    await say("сколько красных?", m.model);
    const [out] = m.outputs(1);
    expect(out.products).toEqual([
      { product: "Красный классический", color: "красный", type: "классический", stock: "много" },
      { product: "Розовый классический", color: "розовый", type: "классический", stock: "много" },
    ]);
    expect(JSON.stringify(out.products)).not.toMatch(/\d/);
    expect(m.asked[0]).toMatchObject({ model: "test-model", effort: "" }); // what «Настройки → Ассистент» saved
    expect(out).toMatchObject({
      pricePerStemToday: [
        { fromStems: 120, price: 200 },
        { fromStems: 1_000, price: 150 },
      ],
      negotiableFromStems: 50_000,
    });
    expect(out).not.toHaveProperty("until"); // the grid's end date read as a promised price (Nikita 28.12.2026)
    expect(sent).toEqual([`${BOT_GREETING}\n\nКрасных много.`]);
  });

  it("answers by the rules and knowledge saved in the CRM from the next message on", async () => {
    const { savePrompt } = await import("./assistant");
    const before = script("Здравствуйте!");
    await say("привет", before.model);
    expect(before.asked[0].instructions).toContain("Не здоровайся"); // the file until the first save
    expect(await savePrompt("knowledge", "  \r\n ")).toMatchObject({ ok: false });
    expect(await savePrompt("knowledge", "Теплица открыта и в воскресенье.\r\n")).toEqual({ ok: true });
    const after = script("Да, открыта.");
    await say("в воскресенье работаете?", after.model);
    expect(after.asked[0].instructions).toContain("Теплица открыта и в воскресенье.\n\n# Условия сезона");
    const [last, first] = await runLog({});
    expect(last.run.rules).not.toBe(first.run.rules); // the journal shows the rules changed
  });

  it("after a change of phone the old number's chat books for the same client (31.12.2026)", async () => {
    await say("Здравствуйте", script("Слушаю.").model);
    await db.update(s.clients).set({ name: "Айгуль", phone: "+77015550001" });
    await say("оформляйте", script([{ name: "create_order", args: order() }], "Готово.").model);
    const [client, ...rest] = await db.select().from(s.clients);
    expect(rest).toEqual([]);
    expect(await db.select().from(s.orders)).toMatchObject([{ clientId: client.id }]);
    const chats = await db.select().from(s.conversations);
    expect(chats.map((c) => [c.externalId, c.clientId]).sort()).toEqual([["77015550001", client.id], [PHONE, client.id]].sort());
  });

  it("refuses to book without a pickup date, and books after «да» the way the site does", async () => {
    const noDate = script(
      [{ name: "update_client", args: { name: "Айгуль", company: "Цветы на Абая" } }],
      [{ name: "create_order", args: order({ pickupDate: null }) }],
      "На какую дату вывоза оформить?",
    );
    await say("4 пачки розовых, оформляйте", noDate.model);
    expect(noDate.outputs(2)[0].error).toMatch(/дата вывоза/);
    expect(await db.select().from(s.orders)).toEqual([]);

    const legal = script([{ name: "create_order", args: order({ legalType: "too", orgName: null }) }], "Как называется ТОО?");
    await say("оформите на ТОО", legal.model);
    expect(legal.outputs(1)[0].error).toMatch(/название ИП или ТОО/); // a legal entity names itself, no BIN asked (call 14.12.2026)

    const yes = script([{ name: "create_order", args: order() }], "Спасибо, Айгуль!");
    await say("да", yes.model);
    const [o] = await db.select().from(s.orders);
    expect(o).toMatchObject({ channel: "whatsapp", createdBy: "client", status: "new", subtotal: 24_000, storageFee: 0, total: 24_000, storageRequested: false, commentClient: expect.stringContaining("Сорта: Strong Love") });
    const [alert] = await db.select().from(s.journal).where(eq(s.journal.action, "Новый заказ"));
    expect(alert.result).toContain(`Новый заказ ${o.number} от бота в WhatsApp`);
    expect(yes.outputs(1)[0]).toMatchObject({ orderNumber: o.number, total: 24_000, prepayment: 9_600 });
    const out = await db.select().from(s.messages).where(eq(s.messages.direction, "out")).orderBy(asc(s.messages.createdAt));
    expect(out.map((x) => [x.author, x.templateKey])).toEqual([
      ["assistant", null], // «На какую дату…»
      ["assistant", null], // «Как называется ТОО?»
      ["system", "booking"], // the same booking the site's order gets
      ["assistant", null],
    ]);
    const [client] = await db.select().from(s.clients);
    expect(client).toMatchObject({ name: "Айгуль", company: "Цветы на Абая" });
  });

  it("«готов оплатить» → ready_to_pay: the order is marked for the manager, the bot stays in the chat and knows where the money stands", async () => {
    await say("4 пачки розовых", script([{ name: "update_client", args: { name: "Айгуль", company: null } }], [{ name: "create_order", args: order() }], "Спасибо!").model);
    const [o] = await db.select().from(s.orders);
    const m = script([{ name: "ready_to_pay", args: { orderNumber: o.number.replace("-", " "), prepaymentPct: 60 } }], "Менеджер выставит счёт Kaspi на ваш номер.");
    await say("готов внести 60%", m.model);
    expect(m.asked[0].input[0]).toMatchObject({
      content: expect.stringMatching(/\d{4}-\d{4} — Заказ оформлен, 24\s000\s₸, предоплата 40 % — 9\s600\s₸ не внесена, бронь ещё не подтверждена менеджером, вывоз 2027-03-06/),
    });
    expect(m.outputs(1)[0].done).toMatch(/готов внести предоплату 14\s400\s₸, подтвердит бронь и выставит счёт Kaspi/);
    const [after] = await db.select().from(s.orders);
    expect(after.prepaymentPct).toBe(60);
    expect(after.payReadyAt).not.toBeNull();
    expect((await conversation()).assistantMutedAt).toBeNull(); // not a handoff: the bot keeps answering
    expect(sent.at(-1)).toBe("Менеджер выставит счёт Kaspi на ваш номер.");

    const wrong = script([{ name: "ready_to_pay", args: { orderNumber: "T-2027-0999", prepaymentPct: null } }], "Уточню номер.");
    await say("счёт по заказу 999", wrong.model);
    expect(wrong.outputs(1)[0].error).toMatch(/нет заказа с таким номером/);
  });

  it("«не знаю, что выбрать» → order_link: the catalog link with this client's contacts", async () => {
    vi.stubEnv("SITE_URL", "https://guldala.kz");
    const m = script([{ name: "order_link", args: {} }], "Вот каталог с фото: ...");
    await say("Не знаю, какие цвета взять", m.model);
    const [out] = m.outputs(1);
    expect(out.url).toMatch(/^https:\/\/guldala\.kz\/tulpan\/sorta\?c=[0-9a-f-]{36}&utm_source=whatsapp&utm_medium=chat$/);
    const { prefill } = await import("./public");
    expect(await prefill(new URL(out.url).searchParams.get("c")!)).toMatchObject({ client: { phone: `+${PHONE}` } });
    // tomorrow at 11 the bot asks whether the order went through, unless the client writes or orders first
    expect(await conversation()).toMatchObject({ followUpAt: new Date(`${addDays(almatyDay(new Date()), 1)}T11:00:00+05:00`), followUpNote: expect.stringContaining("ссылку на каталог") });
  });

  it("in draft mode keeps the answer for Tatiana and offers no create_order", async () => {
    await setMode("draft");
    const m = script("Сколько пачек нужно?");
    await say("Здравствуйте, хочу заказать", m.model);
    expect(sent).toEqual([]);
    const [draft] = await db.select().from(s.messages).where(eq(s.messages.author, "assistant"));
    expect(draft).toMatchObject({ status: "draft", text: `${BOT_GREETING}\n\nСколько пачек нужно?` });
    expect(m.asked[0].tools.map((t) => t.name)).not.toContain("create_order");
  });

  it("stays quiet after Tatiana answers from her phone", async () => {
    const m = script("Здравствуйте!");
    const [first] = await receiveWebhook(handleWebhook({ messages: [{ messageId: "w-1", channelId: CH, chatType: "whatsapp", chatId: PHONE, type: "text", text: "Здравствуйте" }] }));
    await receiveWebhook(handleWebhook({ messages: [{ messageId: "w-2", channelId: CH, chatType: "whatsapp", chatId: PHONE, type: "text", text: "Добрый день!", isEcho: true }] }));
    await replyTo(first, { model: m.model, provider, settleMs: 0 });
    expect(m.asked).toHaveLength(0);
    expect(sent).toEqual([]);
  });

  const hook = (chatId: string, id: string, text: string, isEcho = false) =>
    receiveWebhook(handleWebhook({ messages: [{ messageId: id, channelId: CH, chatType: "whatsapp", chatId, type: "text", text, ...(isEcho && { isEcho }) }] }));

  it("WhatsApp Business's auto-reply doesn't quiet the bot; a day after the manager's last word it answers again, unless switched off by hand (16.12.2026)", async () => {
    await hook(PHONE, "a-1", "Можно ваш прайс?");
    await hook(PHONE, "a-2", "Здравствуйте! Спасибо, что написали. Мы скоро ответим.", true);
    expect((await conversation()).assistantMutedAt).toBeNull();
    const [auto] = await db.select().from(s.messages).where(eq(s.messages.externalMessageId, "a-2"));
    expect(auto).toMatchObject({ author: "system", isEcho: true });

    await hook(PHONE, "a-3", "Добрый день! Сейчас пришлю", true); // the manager herself
    expect((await conversation()).assistantMutedAt).not.toBeNull();
    const dayLater = async () => {
      await db.execute(sql`update messages set created_at = created_at - interval '25 hours'`);
      await db.execute(sql`update conversations set assistant_muted_at = assistant_muted_at - interval '25 hours'`);
    };
    await dayLater();
    const [again] = await hook(PHONE, "a-4", "Так что с ценами?");
    expect((await conversation()).assistantMutedAt).toBeNull();
    await replyTo(again, { model: script("Цены от 200 ₸ за штуку.").model, provider, settleMs: 0 });
    expect(sent.at(-1)).toContain("Цены от 200 ₸ за штуку.");

    const { setAssistantMuted } = await import("./messages");
    await setAssistantMuted((await conversation()).id, true);
    await dayLater();
    await hook(PHONE, "a-5", "Алло?");
    expect((await conversation()).assistantMutedAt).not.toBeNull(); // «Выключить» by hand stays
  });

  it("a client waits in the manager's chat: an alert at 15 minutes in working hours, the bot answers at 45; switched off by hand, the alert only (16.12.2026)", async () => {
    const t = (hm: string) => new Date(`2027-01-11T${hm}:00+05:00`);
    const OTHER = "77011112233";
    await hook(PHONE, "w-1", "Здравствуйте");
    await hook(PHONE, "w-2", "Добрый день! Слушаю", true);
    await hook(PHONE, "w-3", "Сколько стоят красные?");
    await hook(OTHER, "o-1", "Есть белые?");
    const { setAssistantMuted } = await import("./messages");
    const other = (await db.select().from(s.conversations).where(eq(s.conversations.externalId, OTHER)))[0];
    await setAssistantMuted(other.id, true);
    // that day: hello at 11:00, the manager at 11:01, the questions at 11:30
    for (const [id, hm] of [["w-1", "11:00"], ["w-2", "11:01"], ["w-3", "11:30"], ["o-1", "11:30"]])
      await db.update(s.messages).set({ createdAt: t(hm) }).where(eq(s.messages.externalMessageId, id));
    await db.update(s.conversations).set({ assistantMutedAt: t("11:01") }).where(eq(s.conversations.externalId, PHONE));
    await db.update(s.conversations).set({ assistantMutedAt: t("11:00") }).where(eq(s.conversations.id, other.id));

    const m = script("Красные — 200 ₸ за штуку.");
    const alerts = async () => (await db.select().from(s.journal).where(eq(s.journal.action, "Клиент ждёт ответа"))).map((a) => a.result);
    expect(await waitingClients(t("11:46"), { model: m.model, provider })).toBe(0);
    expect(await alerts()).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Клиент ждёт ответа 16 мин[\s\S]*Сколько стоят красные\?[\s\S]*через 29 мин ответит бот/),
        expect.not.stringContaining("ответит бот"),
      ]),
    );
    expect(await waitingClients(t("11:56"), { model: m.model, provider })).toBe(0);
    expect(await alerts()).toHaveLength(2); // one alert per wait
    expect(await waitingClients(t("12:16"), { model: m.model, provider })).toBe(1);
    expect(m.asked[0].input[0]).toMatchObject({ content: expect.stringContaining("никто не ответил уже 45 минут") });
    expect(sent.at(-1)).toContain("Красные — 200 ₸ за штуку.");
    const after = await db.select().from(s.conversations);
    expect(after.find((c) => c.externalId === PHONE)!.assistantMutedAt).toBeNull();
    expect(after.find((c) => c.externalId === OTHER)!.assistantMutedAt).not.toBeNull();
  });

  it("two quick «да»: one order, the second answer names it; a third order waiting for the manager is refused; the alert flags a big bite of the stock (16.12.2026)", async () => {
    await say("Я Айгуль", script([{ name: "update_client", args: { name: "Айгуль", company: null } }], "Приятно!").model);
    const m = script([{ name: "create_order", args: order() }], "Оформила!", [{ name: "create_order", args: order() }], "Заказ уже оформлен.");
    let second: Promise<void> | undefined;
    // the client's second «да» comes while the bot is still booking the first
    const model: Model = async (req) => {
      if (!second) {
        const [x] = await hook(PHONE, "yes-2", "Оформляйте");
        second = replyTo(x, { model, provider, settleMs: 0 });
      }
      return m.model(req);
    };
    await say("да", model);
    await second;
    const [o, ...more] = await db.select().from(s.orders);
    expect(more).toEqual([]);
    expect(m.outputs(3)[0]).toMatchObject({ orderNumber: o.number, sent: expect.stringContaining("второй не создан") });
    expect(sent.slice(-2)).toEqual(["Оформила!", "Заказ уже оформлен."]);

    await say("И ещё 50 пачек розовых", script([{ name: "create_order", args: order({ items: [{ product: "Розовый классический", packs: 50 }] }) }], "Готово.").model);
    const third = script([{ name: "create_order", args: order({ items: [{ product: "Красный классический", packs: 4 }] }) }], "Пока не получится.");
    await say("И 4 пачки красных", third.model);
    expect(third.outputs(1)[0].error).toMatch(/уже 2 заказа ждут подтверждения менеджера/);
    expect(await db.select().from(s.orders)).toHaveLength(2);
    const alerts = (await db.select().from(s.journal).where(eq(s.journal.action, "Новый заказ")).orderBy(asc(s.journal.createdAt))).map((a) => a.result);
    expect(alerts).toEqual([expect.stringContaining("Первый заказ клиента"), expect.stringContaining("Много со Склада: Розовый классический — 50 % свободного")]);
    expect(alerts[1]).not.toContain("Первый заказ");
  });

  it("answers a burst once, a repeated webhook never, and nothing without a key or with the mode off", async () => {
    const m = script("Здравствуйте! Чем помочь?");
    const fresh = await receiveWebhook(
      handleWebhook({
        messages: [
          { messageId: "b-1", channelId: CH, chatType: "whatsapp", chatId: PHONE, type: "text", text: "Здравствуйте" },
          { messageId: "b-2", channelId: CH, chatType: "whatsapp", chatId: PHONE, type: "text", text: "Есть красные?" },
        ],
      }),
    );
    await Promise.all(fresh.map((x) => replyTo(x, { model: m.model, provider, settleMs: 0 })));
    expect(m.asked).toHaveLength(1);
    expect(m.asked[0].input.slice(1)).toEqual([
      { role: "user", content: "Здравствуйте" },
      { role: "user", content: "Есть красные?" },
    ]);
    expect(await receiveWebhook(handleWebhook({ messages: [{ messageId: "b-2", channelId: CH, chatType: "whatsapp", chatId: PHONE, type: "text", text: "Есть красные?" }] }))).toEqual([]);

    vi.stubEnv("OPENAI_API_KEY", "");
    await say("ау", m.model);
    await setMode("off");
    vi.stubEnv("OPENAI_API_KEY", "test");
    await say("ау?", m.model);
    expect(m.asked).toHaveLength(1);
  });

  it("saves the assistant's settings only after the model answers the check", async () => {
    const refusing: Model = async () => {
      throw new Error("400 Unsupported parameter: 'reasoning.effort'");
    };
    const bad = await saveAssistantSettings({ mode: "auto", model: "gpt-4o", effort: "low" }, refusing);
    expect(bad).toMatchObject({ ok: false });
    expect(!bad.ok && bad.error).toMatch(/gpt-4o с размышлением «low»: 400 Unsupported/);
    expect(await assistantSettings()).toMatchObject({ model: "test-model" }); // unchanged

    const checked = script("ок");
    expect(await saveAssistantSettings({ mode: "draft", model: "gpt-6-luna", effort: "none" }, checked.model)).toMatchObject({ ok: true, checked: true });
    expect(checked.asked[0]).toMatchObject({ model: "gpt-6-luna", effort: "none", tools: [] });
    expect(await assistantSettings()).toEqual({ mode: "draft", model: "gpt-6-luna", effort: "none" });
  });
});
