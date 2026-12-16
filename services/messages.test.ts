// Integration: Wazzup webhooks against real Postgres (TEST_DATABASE_URL), fake messaging provider
import { asc, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeProvider, type MessagingProvider } from "@/integrations/messaging";
import { handleWebhook } from "@/integrations/wazzup";

const enabled = !!process.env.TEST_DATABASE_URL;
const CH = "channel-test";
const PHONE = "77018884446";

const wa = (messageId: string, text: string, extra: object = {}) => ({ messageId, channelId: CH, chatType: "whatsapp", chatId: PHONE, type: "text", text, isEcho: false, ...extra });

describe.skipIf(!enabled)("Wazzup webhooks", async () => {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const msg = await import("./messages");
  const receive = (body: object) => msg.receiveWebhook(handleWebhook(body));
  const sendAs = (messageId: string): MessagingProvider => ({ ...fakeProvider, send: async () => ({ messageId }) });

  beforeEach(async () => {
    await db.execute(sql`truncate clients, conversations, messages, app_state, orders, order_events cascade`);
    vi.stubEnv("WAZZUP_CHANNEL_ID", CH);
    vi.stubEnv("WAZZUP_TEST_PHONES", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("stores a message once however often the webhook repeats, and creates the unknown client", async () => {
    expect(await receive({ messages: [wa("w1", "Здравствуйте")] })).toHaveLength(1);
    expect(await receive({ messages: [wa("w1", "Здравствуйте")] })).toEqual([]); // nothing new for the assistant either
    const rows = await db.select().from(s.messages);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ direction: "in", author: "client", text: "Здравствуйте", externalMessageId: "w1" });
    const [client] = await db.select().from(s.clients);
    expect(client).toMatchObject({ phone: `+${PHONE}`, source: "inbound_message", name: "" });
    const [conv] = await db.select().from(s.conversations);
    expect(conv.lastInboundAt).not.toBeNull();
  });

  it("drops service codes from unknown numbers: no client, no bot; a known client's code is kept (16.12.2026)", async () => {
    const otp = (id: string, chatId: string, text: string) => ({ ...wa(id, text), chatId });
    expect(await receive({ messages: [otp("c1", "18482279987", "Hello,*662313* is your verification code.\n\nSecurity reminder: do not share")] })).toEqual([]);
    expect(await receive({ messages: [otp("c2", "15554925747", "Введите номер запроса *553379*, чтобы открыть его подробности и продолжить.")] })).toEqual([]);
    expect(await receive({ messages: [otp("c3", "15550000000", "Ваш код подтверждения: 4821")] })).toEqual([]);
    expect(await db.select().from(s.clients)).toEqual([]);
    expect(await receive({ messages: [wa("c4", "Здравствуйте, нужно 30 пачек к 8 марта, код 1234 не подходит")] })).toEqual([]); // unknown yet: dropped
    await receive({ messages: [wa("c5", "Здравствуйте")] });
    expect(await receive({ messages: [wa("c6", "Код от Kaspi 1234 пришёл")] })).toHaveLength(1); // a client now
    expect(msg.serviceCode("Сколько стоит 1000 штук?")).toBe(false);
    expect(msg.serviceCode("Мой номер 87011234567, код города 727")).toBe(false);
  });

  it("«Новый» on the board: a chat without an order since, gone with an order or «Не актуально», back on a new message (16.12.2026)", async () => {
    const { DEFAULT_SETTINGS } = await import("@/lib/settings");
    const [season] = await db
      .insert(s.seasons)
      .values({ name: "Лиды", ordersOpenFrom: "2026-10-20", peakDate: "2027-03-08", pickupFrom: "2027-03-01", pickupTo: "2027-03-08", status: "open", settings: DEFAULT_SETTINGS })
      .returning();
    const names = async () => (await msg.leads(season.id)).map((l) => l.phone);
    await receive({ messages: [wa("l1", "Здравствуйте, сколько стоят красные?")] });
    await receive({ messages: [wa("l2", "И белые?")] });
    const [lead] = await msg.leads(season.id);
    expect(lead).toMatchObject({ phone: `+${PHONE}`, last: "И белые?" }); // one card however many messages
    expect(await msg.leads(season.id, "8884")).toHaveLength(1);
    expect(await msg.leads(season.id, "Айгуль")).toHaveLength(0);

    const [o] = await db
      .insert(s.orders)
      .values({ number: "L-1", seasonId: season.id, clientId: lead.id, status: "new", createdBy: "client", prepaymentPct: 40, subtotal: 6000, total: 6000 })
      .returning();
    expect(await names()).toEqual([]); // «Заказ оформлен» now
    const ago = (s: number) => new Date(Date.now() - s * 1000);
    await db.update(s.orders).set({ status: "cancelled", updatedAt: ago(20) }).where(eq(s.orders.id, o.id));
    await db.update(s.conversations).set({ lastInboundAt: ago(30) });
    expect(await names()).toEqual([]); // cancelled after the last message: it is in «Отменён»
    await db.update(s.conversations).set({ lastInboundAt: ago(10) });
    expect(await names()).toEqual([`+${PHONE}`]); // wrote again after the cancel

    await msg.closeLead(lead.conversationId);
    expect(await names()).toEqual([]);
    await db.update(s.conversations).set({ lastInboundAt: new Date(Date.now() + 1000) });
    expect(await names()).toEqual([`+${PHONE}`]);
  });

  it("writes what a voice message says into its text; a failure keeps the placeholder (12.12.2026)", async () => {
    const heard: string[] = [];
    const voice = (id: string) => handleWebhook({ messages: [wa(id, "", { type: "audio", contentUri: `https://store.wazzup24.com/${id}.oga` })] });
    await msg.receiveWebhook(voice("v1"), async (uri) => (heard.push(uri), "Здравствуйте, есть красные на 8 марта?"));
    await msg.receiveWebhook(voice("v2"), async () => {
      throw new Error("401");
    });
    await msg.receiveWebhook(voice("v3"), null); // no OpenAI key
    await receive({ messages: [wa("t1", "просто текст")] }); // a text is never sent to be heard
    const rows = await db.select({ id: s.messages.externalMessageId, text: s.messages.text }).from(s.messages).orderBy(asc(s.messages.createdAt));
    expect(rows).toEqual([
      { id: "v1", text: "[голосовое] Здравствуйте, есть красные на 8 марта?" },
      { id: "v2", text: "[голосовое сообщение]" },
      { id: "v3", text: "[голосовое сообщение]" },
      { id: "t1", text: "просто текст" },
    ]);
    expect(heard).toEqual(["https://store.wazzup24.com/v1.oga"]);
  });

  it("skips the echo of a message the CRM sent, also when the echo overtakes Wazzup's answer", async () => {
    // the echo webhook lands while the send is still waiting for Wazzup: the row has no messageId yet
    const racing: MessagingProvider = {
      ...fakeProvider,
      send: async (m) => {
        await receive({ messages: [wa("w-race", m.text, { isEcho: true })] });
        return { messageId: "w-race" };
      },
    };
    expect((await msg.sendMessage({ phone: `+${PHONE}`, text: "Заказ T-2027-0001 принят", templateKey: "booking" }, null, racing)).ok).toBe(true);
    await msg.sendMessage({ phone: `+${PHONE}`, text: "Ещё одно", templateKey: null }, null, sendAs("w-2"));
    await receive({ messages: [wa("w-2", "Ещё одно", { isEcho: true })] });

    const rows = await db.select().from(s.messages).orderBy(asc(s.messages.createdAt));
    expect(rows.map((m) => [m.text, m.author, m.isEcho, m.externalMessageId, m.status])).toEqual([
      ["Заказ T-2027-0001 принят", "system", false, "w-race", "sent"],
      ["Ещё одно", "system", false, "w-2", "sent"],
    ]);
    const [conv] = await db.select().from(s.conversations);
    expect(conv.assistantMutedAt).toBeNull();
  });

  it("writes Tatiana's reply from the phone as the operator's echo and mutes the bot", async () => {
    await receive({ messages: [wa("w1", "Здравствуйте")] });
    expect(await receive({ messages: [wa("w2", "Добрый день! Сейчас посчитаю", { isEcho: true })] })).toEqual([]);
    const [echo] = await db.select().from(s.messages).where(eq(s.messages.externalMessageId, "w2"));
    expect(echo).toMatchObject({ direction: "out", author: "operator", isEcho: true });
    const [conv] = await db.select().from(s.conversations);
    expect(conv.assistantMutedAt).not.toBeNull();
  });

  it("the manager's own words from the CRM quiet the bot, a template doesn't (15.12.2026)", async () => {
    const actor = { id: "00000000-0000-4000-8000-000000000001", role: "operator" as const };
    await msg.sendMessage({ phone: `+${PHONE}`, text: "Сезон открыт", templateKey: "season_open" }, actor, sendAs("s1"));
    expect((await db.select().from(s.conversations))[0].assistantMutedAt).toBeNull();
    await msg.sendMessage({ phone: `+${PHONE}`, text: "Договор пришлю сегодня", templateKey: "message" }, actor, sendAs("s2")); // «Своё сообщение» in the client card
    expect((await db.select().from(s.conversations))[0].assistantMutedAt).not.toBeNull();
  });

  it("«Включить бота везде» turns on every quiet chat except one waiting for the manager", async () => {
    await receive({ messages: [wa("w1", "Здравствуйте"), wa("w2", "Добрый день", { isEcho: true }), wa("w3", "Привет", { chatId: "77010000001" })] });
    const [waiting] = await db.select().from(s.conversations).where(eq(s.conversations.externalId, "77010000001"));
    await db.update(s.conversations).set({ assistantMutedAt: new Date(), handoffAt: new Date() }).where(eq(s.conversations.id, waiting.id));
    expect((await msg.mutedChats()).map((c) => c.phone)).toEqual([`+${PHONE}`]);
    expect(await msg.unmuteAll()).toBe(1);
    const rows = await db.select().from(s.conversations).orderBy(asc(s.conversations.externalId));
    expect(rows.map((r) => [r.externalId, !!r.assistantMutedAt])).toEqual([["77010000001", true], [PHONE, false]]);
    expect(await msg.mutedChats()).toEqual([]);
  });

  it("moves statuses forward only and explains errors in words", async () => {
    await msg.sendMessage({ phone: `+${PHONE}`, text: "a", templateKey: null }, null, sendAs("s1"));
    await msg.sendMessage({ phone: `+${PHONE}`, text: "b", templateKey: null }, null, sendAs("s2"));
    await receive({ statuses: [{ messageId: "s1", status: "read" }, { messageId: "s1", status: "delivered" }, { messageId: "s2", status: "error", error: { error: "BAD_CONTACT" } }] });
    const rows = await db.select().from(s.messages).orderBy(asc(s.messages.createdAt));
    expect(rows.map((m) => [m.text, m.status, m.error])).toEqual([
      ["a", "read", null],
      ["b", "error", "этого номера нет в WhatsApp"],
    ]);
    expect(rows[0].readAt).not.toBeNull();
  });

  it("keeps the channel state and the time of the last webhook", async () => {
    await receive({ channelsUpdates: [{ channelId: CH, state: "phoneUnavailable" }, { channelId: "someone-else", state: "active" }] });
    const info = await msg.channelInfo();
    expect(info.state).toBe("phoneUnavailable");
    expect(info.webhookAt).not.toBeNull();
  });

  it("ignores other people's chats and other channels while WAZZUP_TEST_PHONES is set", async () => {
    vi.stubEnv("WAZZUP_TEST_PHONES", `+${PHONE}`);
    const fresh = await receive({
      messages: [
        wa("x1", "личное", { chatId: "77770000001" }),
        wa("x2", "ответ с телефона", { chatId: "77770000001", isEcho: true }),
        wa("x3", "другой канал", { channelId: "someone-else" }),
        wa("x4", "тест"),
      ],
    });
    expect(fresh).toHaveLength(1);
    expect((await db.select().from(s.messages)).map((m) => m.text)).toEqual(["тест"]);
    expect((await db.select().from(s.clients)).map((c) => c.phone)).toEqual([`+${PHONE}`]);
  });

  it("answers Wazzup's test post and hides from a wrong secret", async () => {
    vi.stubEnv("WAZZUP_WEBHOOK_SECRET", "s3cret");
    const { POST } = await import("@/app/webhooks/wazzup/[secret]/route");
    const post = (secret: string) => POST(new Request("http://crm/webhooks", { method: "POST", body: JSON.stringify({ test: true }) }), { params: Promise.resolve({ secret }) });
    expect((await post("s3cret")).status).toBe(200);
    expect((await post("wrong")).status).toBe(404);
  });
});
