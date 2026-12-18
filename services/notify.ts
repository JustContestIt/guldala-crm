// Telegram alerts to the manager (Nikita 14.12.2026, call item 9): the bot handed a chat over, a new order came from the
// site or the bot. Never breaks what called it; without keys nothing is sent and «Настройки → Журнал» says why
import { and, count, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { conversations, orders } from "@/db/schema";
import { lastChat, tgSend } from "@/integrations/telegram";
import { dm, hhmm, num, prettyPhone, tenge } from "@/lib/format";
import { available } from "./catalog";
import { record } from "./journal";
import type { OrderCardData } from "./orders";
import { readState, saveState } from "./settings";

const deps = { send: tgSend, find: lastChat };

async function keep(chat: string) {
  await saveState("keys", { TELEGRAM_CHAT_ID: chat });
  process.env.TELEGRAM_CHAT_ID = chat;
}

export async function notifyManager(action: string, text: string, d = deps) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  let chat = process.env.TELEGRAM_CHAT_ID;
  try {
    if (!token) throw new Error("Telegram не подключён: «Настройки → Ключи»");
    if (!chat) {
      // the first alert after someone wrote /start to the bot finds its chat and keeps it
      chat = (await d.find(token)) ?? undefined;
      if (!chat) throw new Error("Чат не найден: напишите боту /start в Telegram");
      await keep(chat);
    }
    await d.send(token, chat, text).catch(async (e) => {
      // a group made a supergroup (Telegram does it on its own) gets a new id: the alert goes there and keeps it
      const to = (e as { migrateTo?: number }).migrateTo;
      if (!to) throw e;
      await keep(String(to));
      await d.send(token, String(to), text);
    });
    await record({ source: "telegram", action, ok: true, result: text });
    return true;
  } catch (e) {
    await record({ source: "telegram", action, ok: false, result: `${e instanceof Error ? e.message : e}\n\n${text}` });
    return false;
  }
}

const crm = (p: string) => `${process.env.PUBLIC_URL ?? ""}${p}`;

// Technical alerts (Nikita 18.12.2026, after a Wazzup QR found by chance): something switched off or broke. Marked as such for
// the managers, tagging the one who fixes it. One alert per `what` while it stays broken (again after a day), and one line
// when it works again; problem = null is «works». Never throws: it runs inside what failed
const TECH_TAG = "@justcontestit";
const TECH_REPEAT_MS = 24 * 3_600_000;

export async function techAlert(what: string, problem: string | null, now = new Date()) {
  try {
    const seen = (await readState("tech-alerts"))[what] as { at: string } | null | undefined;
    if (!problem) {
      if (!seen) return;
      await saveState("tech-alerts", { [what]: null });
      await notifyManager("Техническое уведомление", `✅ Техническое уведомление\n${what}: снова работает`);
      return;
    }
    if (seen && now.getTime() - Date.parse(seen.at) < TECH_REPEAT_MS) return;
    await saveState("tech-alerts", { [what]: { at: now.toISOString() } });
    await notifyManager("Техническое уведомление", [`🛠 Техническое уведомление для ${TECH_TAG}`, `${what}: ${problem}`, crm("/settings/journal")].join("\n"));
  } catch (e) {
    console.error(`[tech-alert] ${what}: ${e}`);
  }
}
const who = (c: { name: string; company: string | null; phone: string }) => `${[c.company, c.name].filter(Boolean).join(", ") || "Без имени"} · ${prettyPhone(c.phone)}`;

export const handoffAlert = (c: { id: string; name: string; company: string | null; phone: string }, reason: string) =>
  ["Бот передал чат менеджеру", who(c), `Вопрос: ${reason}`, crm(`/clients/${c.id}#chat`)].join("\n");

// The client's messages wait in the manager's chat (16.12.2026); takeOverIn: when the bot answers itself, null = never (muted by hand)
export const waitAlert = (c: { id: string; name: string; company: string | null; phone: string }, minutes: number, last: string, takeOverIn: number | null) =>
  [
    `Клиент ждёт ответа ${minutes} мин`,
    who(c),
    `Последнее сообщение: ${last.length > 200 ? `${last.slice(0, 200)}…` : last}`,
    takeOverIn ? `Если никто не ответит, через ${takeOverIn - minutes} мин ответит бот` : "",
    crm(`/clients/${c.id}#chat`),
  ]
    .filter(Boolean)
    .join("\n");

// legalType from the site or the bot: anything but «person» is a legal entity (call 14.12.2026, item 12)
export function orderAlert(card: OrderCardData, channel: string, legal: { legalType: string; orgName: string; company: string }, hints: string[] = []) {
  const { order: o, client, items } = card;
  const stems = items.reduce((a, i) => a + i.qtyPacks * i.packSize, 0);
  const when = o.pickupDate ? ` · вывоз ${dm(o.pickupDate)}${o.pickupTime ? ` ${hhmm(o.pickupTime)}` : ""}` : "";
  return [
    `Новый заказ ${o.number} ${channel === "whatsapp" ? "от бота в WhatsApp" : "с сайта"}`,
    who(client),
    `${num(stems)} шт · ${tenge(o.total)}${when}`,
    legal.legalType && legal.legalType !== "person" ? `Оформление на юр. лицо: ${legal.orgName || legal.company || "название не указано"}` : "",
    ...hints,
    crm(`/orders/${o.id}`),
  ]
    .filter(Boolean)
    .join("\n");
}

const BIG_SHARE = 0.3; // an order taking this share of a variety's free stock is pointed out

// What makes an order worth a second look before confirming (16.12.2026): the client's first, or a big bite of the free stock
async function orderHints({ order: o, client, items }: OrderCardData) {
  const [[before], free] = await Promise.all([
    db.select({ n: count() }).from(orders).where(and(eq(orders.clientId, client.id), ne(orders.id, o.id))),
    available(o.seasonId, db, o.id),
  ]);
  const big = items.flatMap((i) => {
    const left = Math.max(0, free.get(i.substituteProductId ?? i.productId) ?? 0);
    if (i.qtyStems > left) return [`${i.name} — больше, чем свободно`];
    return i.qtyStems >= left * BIG_SHARE ? [`${i.name} — ${Math.round((i.qtyStems / left) * 100)} % свободного`] : [];
  });
  return [before.n === 0 ? "Первый заказ клиента" : "", big.length ? `Много со Склада: ${big.join("; ")}` : ""];
}

// After an order from the site or the bot: the manager's alert, and a «получилось ли оформить?» follow-up has nothing to ask
export async function orderPlaced(card: OrderCardData, channel: string, legal: { legalType: string; orgName: string; company: string }) {
  await db.update(conversations).set({ followUpAt: null, followUpNote: null }).where(eq(conversations.clientId, card.client.id));
  await notifyManager("Новый заказ", orderAlert(card, channel, legal, await orderHints(card)));
}
