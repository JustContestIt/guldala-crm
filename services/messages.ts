// WhatsApp dialog (spec §3.5, §12): Tatiana previews, edits and sends one message at a time; webhooks bring the rest
import { and, asc, desc, eq, getTableColumns, gt, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { appState, clients, conversations, messages, orderEvents } from "@/db/schema";
import { normalizePhone, PHONE_ERROR } from "@/lib/format";
import { CHANNEL_STATE, chatAllowed, messaging, type InMessage, type MessagingProvider, type Webhook } from "@/integrations/messaging";
import { transcribe } from "@/integrations/openai";
import { techAlert } from "./notify";
import type { Actor } from "./orders";
import { saveState } from "./settings";

export type SendInput = { phone: string; text: string; templateKey: string | null; orderId?: string | null };

// The client and their WhatsApp dialog for a normalized phone, created on first use:
// whoever is written to is a client from now on (they wrote to Tatiana's WhatsApp first)
export async function whatsappConversation(phone: string, patch: Partial<typeof conversations.$inferInsert> = {}) {
  const chatId = phone.slice(1); // Wazzup wants digits only
  // the old number of a client whose phone was changed (updateClient): the chat stays theirs, unless someone has this number now
  const [theirs] = await db
    .select({ id: conversations.clientId })
    .from(conversations)
    .where(and(eq(conversations.channel, "whatsapp"), eq(conversations.externalId, chatId), sql`not exists (select 1 from clients c where c.phone = ${phone})`));
  const [client] = theirs
    ? [theirs]
    : await db
        .insert(clients)
        .values({ phone, source: "inbound_message", clientType: "new" })
        .onConflictDoUpdate({ target: clients.phone, set: { phone } })
        .returning({ id: clients.id });
  const [conv] = await db
    .insert(conversations)
    .values({ clientId: client.id, channel: "whatsapp", externalId: chatId, providerChannelId: process.env.WAZZUP_CHANNEL_ID || null, ...patch })
    .onConflictDoUpdate({ target: [conversations.channel, conversations.externalId], set: { clientId: client.id, ...patch } })
    .returning({ id: conversations.id });
  return { clientId: client.id, conversationId: conv.id, chatId };
}

type Outgoing = { id: string; conversationId: string; chatId: string; text: string; templateKey: string | null; orderId: string | null };

// One attempt through the provider: the message row tells how it went, and the order journal when there is an order
async function deliver(m: Outgoing, actor: Actor | null, provider: MessagingProvider) {
  const event = (type: "message_sent" | "notification", payload: Record<string, unknown>) =>
    m.orderId ? db.insert(orderEvents).values({ orderId: m.orderId, type, payload, actorType: actor ? "user" : "system", actorId: actor?.id ?? null }) : null;
  try {
    const { messageId } = await provider.send({ chatId: m.chatId, text: m.text, crmMessageId: m.id });
    // the webhook echo may have overtaken this answer (storeEcho): keep the id it set and a later status
    await db
      .update(messages)
      .set({
        status: sql`case when ${messages.status} = 'queued' then 'sent'::message_status else ${messages.status} end`,
        externalMessageId: sql`coalesce(${messages.externalMessageId}, ${messageId || null})`,
        sentAt: new Date(),
      })
      .where(eq(messages.id, m.id));
    await db.update(conversations).set({ lastMessageAt: new Date() }).where(eq(conversations.id, m.conversationId));
    await event("message_sent", { template: m.templateKey, messageId, provider: provider.name });
    return { ok: true as const, provider: provider.name };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await db.update(messages).set({ status: "error", error }).where(eq(messages.id, m.id));
    await event("notification", { template: m.templateKey, error });
    return { ok: false as const, error: `Не отправилось: ${error}. Скопируйте текст и отправьте вручную.` };
  }
}

export async function sendMessage(input: SendInput, actor: Actor | null, provider: MessagingProvider = messaging()) {
  const phone = normalizePhone(input.phone);
  const text = input.text.trim();
  if (!phone) return { ok: false as const, error: PHONE_ERROR };
  if (!text) return { ok: false as const, error: "Пустое сообщение" };

  // the manager answered: the chat leaves «Ждут менеджера»; her own words (not a template) quiet the bot, as from the phone.
  // «Своё сообщение» in the client card sends the key "message"
  const own = !input.templateKey || input.templateKey === "message";
  const { conversationId, chatId } = await whatsappConversation(phone, actor ? { handoffAt: null, ...(own && { assistantMutedAt: new Date() }) } : {});
  const [msg] = await db
    .insert(messages)
    .values({ conversationId, direction: "out", author: actor ? "operator" : "system", text, status: "queued", templateKey: input.templateKey })
    .returning({ id: messages.id });
  return deliver({ id: msg.id, conversationId, chatId, text, templateKey: input.templateKey, orderId: input.orderId ?? null }, actor, provider);
}

// A row queued earlier (a broadcast) goes out the same way as any message
export async function sendQueued(id: string, provider: MessagingProvider = messaging()) {
  const [m] = await db
    .select({ id: messages.id, conversationId: messages.conversationId, text: messages.text, templateKey: messages.templateKey, chatId: conversations.externalId })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(and(eq(messages.id, id), eq(messages.status, "queued")));
  if (!m) return { ok: false as const, error: "Сообщение уже отправлено или удалено" };
  return deliver({ ...m, orderId: null }, null, provider);
}

// The assistant's draft goes out as written or as Tatiana corrected it; the author stays `assistant` (spec §19)
export async function sendDraft(id: string, text: string, actor: Actor | null, provider: MessagingProvider = messaging()) {
  const body = text.trim();
  if (!body) return { ok: false as const, error: "Пустое сообщение" };
  const [msg] = await db
    .update(messages)
    .set({ text: body, status: "queued" })
    .where(and(eq(messages.id, id), eq(messages.status, "draft")))
    .returning({ id: messages.id, conversationId: messages.conversationId });
  if (!msg) return { ok: false as const, error: "Черновик уже отправлен или удалён" };
  const [conv] = await db.select({ chatId: conversations.externalId }).from(conversations).where(eq(conversations.id, msg.conversationId));
  return deliver({ ...msg, chatId: conv.chatId, text: body, templateKey: null, orderId: null }, actor, provider);
}

export async function deleteDraft(id: string) {
  const r = await db.delete(messages).where(and(eq(messages.id, id), eq(messages.status, "draft"))).returning({ id: messages.id });
  return r.length ? { ok: true as const } : { ok: false as const, error: "Черновик уже отправлен или удалён" };
}

// «Бот молчит» in one chat: set when the manager writes herself (from the phone or the CRM), lifted by the button in the client card (spec §19)
export async function setAssistantMuted(conversationId: string, muted: boolean) {
  await db
    .update(conversations)
    .set(muted ? { assistantMutedAt: new Date() } : { assistantMutedAt: null, handoffAt: null })
    .where(eq(conversations.id, conversationId));
}

// «Включить бота во всех чатах» on «Клиенты» (Алиям 15.12.2026); chats still waiting for the manager after a handoff stay quiet
const quiet = () => and(isNotNull(conversations.assistantMutedAt), isNull(conversations.handoffAt));
// who they are, to switch the bot on one by one (Алиям 16.12.2026), the latest first
export const mutedChats = () =>
  db
    .select({ id: clients.id, name: clients.name, company: clients.company, phone: clients.phone, conversationId: conversations.id, mutedAt: conversations.assistantMutedAt })
    .from(conversations)
    .innerJoin(clients, eq(clients.id, conversations.clientId))
    .where(quiet())
    .orderBy(desc(conversations.assistantMutedAt));
export async function unmuteAll() {
  return (await db.update(conversations).set({ assistantMutedAt: null }).where(quiet()).returning({ id: conversations.id })).length;
}

// ——— webhooks (spec §12) ———

// A new message from a client: what the assistant answers
export type Inbound = { id: string; conversationId: string; clientId: string; chatId: string; type: string };

// What a voice message says, into its text (Nikita 12.12.2026): the bot answers it and Tatiana reads it in the chat.
// No OpenAI key, no link or a failure: «[голосовое сообщение]» stays, as before
export type Listen = (uri: string) => Promise<string>;

async function hear(id: string, m: InMessage, listen: Listen | null) {
  const uri = m.attachments[0]?.uri;
  if (m.type !== "audio" || !uri || !listen) return;
  try {
    const words = await listen(uri);
    if (words) await db.update(messages).set({ text: `[голосовое] ${words}` }).where(eq(messages.id, id));
  } catch (e) {
    console.error(`[wazzup] voice message ${id} not transcribed:`, e instanceof Error ? e.message : e);
  }
}

async function storeInbound(m: InMessage, listen: Listen | null): Promise<Inbound | null> {
  const { clientId, conversationId } = await whatsappConversation(`+${m.chatId}`);
  const [row] = await db
    .insert(messages)
    .values({ conversationId, direction: "in", author: "client", text: m.text, attachments: m.attachments, externalMessageId: m.messageId, status: "delivered" })
    .onConflictDoNothing({ target: messages.externalMessageId })
    .returning({ id: messages.id, createdAt: messages.createdAt });
  if (!row) return null; // a repeated webhook: stored and answered the first time
  // the client wrote: a follow-up the bot planned is moot (its answer may plan a new one)
  await db.update(conversations).set({ lastMessageAt: row.createdAt, lastInboundAt: row.createdAt, followUpAt: null }).where(eq(conversations.id, conversationId));
  // the manager wrote and then left the chat for a day: the bot answers again (Nikita 16.12.2026); «Выключить» by hand stays
  await db
    .update(conversations)
    .set({ assistantMutedAt: null })
    .where(
      and(
        eq(conversations.id, conversationId),
        isNotNull(conversations.assistantMutedAt),
        mutedByMessage(sql`${conversationId}::uuid`, sql`${conversations.assistantMutedAt}`),
        sql`not exists (select 1 from messages o where o.conversation_id = ${conversationId} and o.author = 'operator' and o.created_at > now() - interval '24 hours')`,
      ),
    );
  await hear(row.id, m, listen); // before the bot reads the chat
  return { id: row.id, conversationId, clientId, chatId: m.chatId, type: m.type };
}

async function storeEcho(m: InMessage) {
  const { conversationId } = await whatsappConversation(`+${m.chatId}`);
  const [known] = await db.select({ id: messages.id }).from(messages).where(eq(messages.externalMessageId, m.messageId));
  if (known) return; // the echo of a message the CRM sent
  // ours still in flight: the echo overtook Wazzup's answer to the send, so the row has no messageId yet
  const claimed = await db.execute(sql`
    update messages set external_message_id = ${m.messageId}
    where id = (select id from messages
      where conversation_id = ${conversationId} and direction = 'out' and not is_echo and external_message_id is null
        and status in ('queued', 'sent') and text = ${m.text} and created_at > now() - interval '10 minutes'
      order by created_at limit 1 for update skip locked)
    returning id`);
  if (claimed.length) return;
  // Tatiana wrote from her phone or Wazzup's chat: history, and the bot keeps quiet in this chat. WhatsApp Business's own
  // auto-reply is history only: nobody wrote, the bot goes on
  const auto = autoReply(m.text);
  const [row] = await db
    .insert(messages)
    .values({ conversationId, direction: "out", author: auto ? "system" : "operator", isEcho: true, text: m.text, attachments: m.attachments, externalMessageId: m.messageId, status: "sent", sentAt: new Date() })
    .onConflictDoNothing({ target: messages.externalMessageId })
    .returning({ id: messages.id });
  if (row)
    await db
      .update(conversations)
      .set({ lastMessageAt: new Date(), ...(!auto && { assistantMutedAt: sql`coalesce(${conversations.assistantMutedAt}, now())`, handoffAt: null }) })
      .where(eq(conversations.id, conversationId));
}

// WhatsApp Business answers by itself (greeting, «Нет на месте», out of hours): it comes as an echo, like the manager's
// message, and once muted the bot for a client asking prices (16.12.2026).
// shortcut: the texts seen in the chats by 16.12.2026; a new auto-reply text goes into this list
const AUTO_REPLIES = [
  "Здравствуйте! Спасибо, что написали",
  "Сейчас мы закрыты",
  "Здравствуйте! Добро пожаловать в тепличный комплекс GULDALA",
  "Спасибо за ваше сообщение! Мы не можем ответить",
];
export const autoReply = (text: string) => AUTO_REPLIES.some((a) => text.trim().startsWith(a));

// The bot went quiet because the manager wrote (from the phone or the CRM), not by «Выключить» in the client card: her
// message stands at the moment of muting. Only such a chat gets its bot back by itself (16.12.2026)
export const mutedByMessage = (conv: SQL, mutedAt: SQL) =>
  sql`exists (select 1 from messages o where o.conversation_id = ${conv} and o.author = 'operator'
    and o.created_at between ${mutedAt} - interval '1 minute' and ${mutedAt} + interval '1 minute')`;

// A login or verification code some service sends to the business number (16.12.2026: «Hello,*662313* is your verification
// code», «Введите номер запроса *553379*»): a code in bold, or a code word with 4–8 digits. Such a message from a number the
// CRM doesn't know is dropped, so it makes no client and no bot answer; a known client's message is always kept.
// shortcut: a new client whose first words are «промокод 2024» is dropped too; widen the check if a real client is lost
export const serviceCode = (text: string) =>
  /\*\d{4,8}\*/.test(text) || (/(код|code|kod|otp|парол|password|verif|подтвержд|растау)/i.test(text) && /(?<![\d+])\d{4,8}(?!\d)/.test(text));
const knownPhone = async (chatId: string) =>
  (await db.$count(clients, eq(clients.phone, `+${chatId}`))) + (await db.$count(conversations, eq(conversations.externalId, chatId))) > 0; // a chat without its phone: the client's old number

// Statuses only move forward: a late «delivered» doesn't undo «read»
const BEFORE = { sent: ["queued"], delivered: ["queued", "sent"], read: ["queued", "sent", "delivered"], error: ["queued", "sent", "delivered"] } as const;

export async function receiveWebhook(w: Webhook, listen: Listen | null = process.env.OPENAI_API_KEY ? transcribe : null): Promise<Inbound[]> {
  const channel = process.env.WAZZUP_CHANNEL_ID;
  const ours = w.messages.filter((m) => (!channel || m.channelId === channel) && chatAllowed(m.chatId));
  const skipped = w.messages.length - ours.length;
  // counts only: the skipped ones are other people's chats (the test channel is Nikita's own number)
  console.log(`[wazzup] webhook: ${ours.length} messages, ${w.statuses.length} statuses, ${w.channels.length} channel updates${skipped ? `, ${skipped} skipped` : ""}`);
  await saveState("wazzup:webhook", {});
  for (const c of w.channels) if (c.channelId === channel) await saveState("wazzup:channel", { state: c.state });
  // shortcut: a status that comes before the CRM stored its send's messageId is lost (stays «sent»); hold such statuses if it shows up live
  for (const s of w.statuses)
    await db
      .update(messages)
      .set({ status: s.status, error: s.error, ...(s.status === "read" && { readAt: new Date() }) })
      .where(and(eq(messages.externalMessageId, s.messageId), inArray(messages.status, [...BEFORE[s.status]])));
  const fresh: Inbound[] = [];
  for (const m of ours) {
    if (m.isEcho) await storeEcho(m);
    else if (serviceCode(m.text) && !(await knownPhone(m.chatId))) console.log("[wazzup] a service code from an unknown number dropped");
    else {
      const r = await storeInbound(m, listen);
      if (r) fresh.push(r);
    }
  }
  return fresh;
}

// «Настройки → WhatsApp»: subscribe the webhooks (Wazzup checks the address first) and read the channel state
export async function connectChannel(provider: MessagingProvider = messaging()) {
  const secret = process.env.WAZZUP_WEBHOOK_SECRET;
  const base = process.env.PUBLIC_URL;
  if (!secret || !base) return { ok: false as const, error: "Не заданы WAZZUP_WEBHOOK_SECRET и PUBLIC_URL" };
  try {
    const uri = await provider.subscribe(`${base}/webhooks/wazzup/${secret}`);
    const ch = await provider.channelStatus();
    await saveState("wazzup:channel", ch);
    return uri === `${base}/webhooks/wazzup/${secret}` ? { ok: true as const, state: ch.state } : { ok: false as const, error: "Wazzup не сохранил адрес вебхука" };
  } catch (e) {
    return { ok: false as const, error: `Не получилось: ${e instanceof Error ? e.message : e}` };
  }
}

// The 10-minute timer (instrumentation.ts): the channel as Wazzup has it now, a technical alert when it stops (Nikita 18.12.2026:
// a QR to scan was found by chance). «init» is a channel starting up: neither broken nor back yet
export async function watchChannel(provider: MessagingProvider = messaging()) {
  const down = "Пока это так, бот не видит сообщений клиентов, а CRM не может им писать";
  let ch;
  try {
    ch = await provider.channelStatus();
  } catch (e) {
    return techAlert("WhatsApp", `${e instanceof Error ? e.message : e}. ${down}`);
  }
  await saveState("wazzup:channel", ch);
  if (ch.state !== "init") await techAlert("WhatsApp", ch.state === "active" ? null : `${CHANNEL_STATE[ch.state] ?? ch.state}. ${down}`);
}

// ——— reads ———

export async function channelInfo() {
  const rows = await db.select().from(appState).where(inArray(appState.key, ["wazzup:channel", "wazzup:webhook"]));
  const ch = rows.find((r) => r.key === "wazzup:channel");
  return {
    state: (ch?.value.state as string | undefined) ?? null,
    phone: (ch?.value.phone as string | undefined) ?? null,
    stateAt: ch?.updatedAt ?? null,
    webhookAt: rows.find((r) => r.key === "wazzup:webhook")?.updatedAt ?? null,
  };
}

// The client card: the WhatsApp dialog, last 30 messages oldest first (drafts included). A client whose phone was changed has
// a chat per number: all are read as one, `conversation` (the bot's switch) is the one last spoken in
export async function clientChat(clientId: string) {
  const [conv] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.clientId, clientId), eq(conversations.channel, "whatsapp")))
    .orderBy(sql`${conversations.lastMessageAt} desc nulls last`)
    .limit(1);
  if (!conv) return null;
  const rows = await db
    .select({ ...getTableColumns(messages), chatId: conversations.externalId })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(eq(conversations.clientId, clientId))
    .orderBy(desc(messages.createdAt))
    .limit(30);
  return { conversation: conv, messages: rows.reverse() };
}

const who = { id: clients.id, name: clients.name, company: clients.company, phone: clients.phone };

// «Написали, но заказа нет» (spec §5.1): a message in the last 24 h and no live order this season
export async function wroteNoOrder(seasonId: string) {
  return db
    .select({ ...who, at: conversations.lastInboundAt, mutedAt: conversations.assistantMutedAt })
    .from(conversations)
    .innerJoin(clients, eq(clients.id, conversations.clientId))
    .where(
      and(
        gt(conversations.lastInboundAt, new Date(Date.now() - 86_400_000)),
        sql`not exists (select 1 from orders o where o.client_id = ${clients.id} and o.season_id = ${seasonId} and o.status in ('new', 'confirmed', 'prepaid', 'ready'))`,
      ),
    )
    .orderBy(desc(conversations.lastInboundAt));
}

// «Новый» on the board (Алиям 16.12.2026): everyone who wrote in WhatsApp and has no order since, whether the bot or the
// manager talks to them; one card per chat. Off the board once an order of the season is live or changed after the client's
// last message (it is in its own column then), or by «Не актуально» until the client writes again
export async function leads(seasonId: string, q = "") {
  const s = q.trim();
  const digits = s.replace(/\D/g, "");
  return db
    .select({
      ...who,
      conversationId: conversations.id,
      at: conversations.lastInboundAt,
      mutedAt: conversations.assistantMutedAt,
      last: sql<string | null>`(select m.text from messages m where m.conversation_id = ${conversations.id} and m.direction = 'in' order by m.created_at desc limit 1)`,
    })
    .from(conversations)
    .innerJoin(clients, eq(clients.id, conversations.clientId))
    .where(
      and(
        isNotNull(conversations.lastInboundAt),
        or(isNull(conversations.leadClosedAt), gt(conversations.lastInboundAt, conversations.leadClosedAt)),
        sql`not exists (select 1 from orders o where o.client_id = ${clients.id} and o.season_id = ${seasonId}
          and (o.status in ('new', 'confirmed', 'prepaid', 'ready') or o.updated_at >= ${conversations.lastInboundAt}))`,
        s ? or(ilike(clients.name, `%${s}%`), ilike(clients.company, `%${s}%`), digits.length >= 4 ? ilike(clients.phone, `%${digits}%`) : undefined) : undefined,
      ),
    )
    .orderBy(desc(conversations.lastInboundAt));
}

export const closeLead = (conversationId: string) => db.update(conversations).set({ leadClosedAt: new Date() }).where(eq(conversations.id, conversationId));

// «Ждут менеджера» (14.12.2026): chats the bot handed over that no one from our side has answered yet, oldest first
export async function waitingManager() {
  return db
    .select({ ...who, at: conversations.handoffAt, reason: conversations.handoffReason })
    .from(conversations)
    .innerJoin(clients, eq(clients.id, conversations.clientId))
    .where(isNotNull(conversations.handoffAt))
    .orderBy(asc(conversations.handoffAt));
}

// Clients with assistant drafts waiting for «Отправить»
export async function draftClients() {
  return db
    .select({ ...who, drafts: sql<number>`count(*)::int` })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .innerJoin(clients, eq(clients.id, conversations.clientId))
    .where(eq(messages.status, "draft"))
    .groupBy(clients.id);
}
