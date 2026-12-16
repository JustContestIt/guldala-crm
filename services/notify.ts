// Telegram alerts to the manager (Nikita 14.12.2026, call item 9): the bot handed a chat over, a new order came from the
// site or the bot. Never breaks what called it; without keys nothing is sent and «Настройки → Журнал» says why
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations } from "@/db/schema";
import { lastChat, tgSend } from "@/integrations/telegram";
import { dm, hhmm, num, prettyPhone, tenge } from "@/lib/format";
import { record } from "./journal";
import type { OrderCardData } from "./orders";
import { saveState } from "./settings";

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
const who = (c: { name: string; company: string | null; phone: string }) => `${[c.company, c.name].filter(Boolean).join(", ") || "Без имени"} · ${prettyPhone(c.phone)}`;

export const handoffAlert = (c: { id: string; name: string; company: string | null; phone: string }, reason: string) =>
  ["Бот передал чат менеджеру", who(c), `Вопрос: ${reason}`, crm(`/clients/${c.id}#chat`)].join("\n");

// legalType from the site or the bot: anything but «person» is a legal entity (call 14.12.2026, item 12)
export function orderAlert(card: OrderCardData, channel: string, legal: { legalType: string; orgName: string; company: string }) {
  const { order: o, client, items } = card;
  const stems = items.reduce((a, i) => a + i.qtyPacks * i.packSize, 0);
  const when = o.pickupDate ? ` · вывоз ${dm(o.pickupDate)}${o.pickupTime ? ` ${hhmm(o.pickupTime)}` : ""}` : "";
  return [
    `Новый заказ ${o.number} ${channel === "whatsapp" ? "от бота в WhatsApp" : "с сайта"}`,
    who(client),
    `${num(stems)} шт · ${tenge(o.total)}${when}`,
    legal.legalType && legal.legalType !== "person" ? `Оформление на юр. лицо: ${legal.orgName || legal.company || "название не указано"}` : "",
    crm(`/orders/${o.id}`),
  ]
    .filter(Boolean)
    .join("\n");
}

// After an order from the site or the bot: the manager's alert, and a «получилось ли оформить?» follow-up has nothing to ask
export async function orderPlaced(card: OrderCardData, channel: string, legal: { legalType: string; orgName: string; company: string }) {
  await db.update(conversations).set({ followUpAt: null, followUpNote: null }).where(eq(conversations.clientId, card.client.id));
  await notifyManager("Новый заказ", orderAlert(card, channel, legal));
}
