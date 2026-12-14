// «Настройки → Ключи» (Nikita 12.12.2026): the owner pastes the Wazzup, OpenAI and Telegram keys in the CRM instead of the server's .env.
// A key is checked with its service first, kept in app_state "keys" and copied into process.env, where every reader
// already looks; instrumentation.ts copies them again at start, so a key saved here wins over the .env one.
// shortcut: plain text in the database and its dumps, as in the .env file; encrypt if the dumps ever leave the team
import { CHANNEL_STATE } from "@/integrations/messaging";
import { checkKey } from "@/integrations/openai";
import { botName, lastChat, tgSend } from "@/integrations/telegram";
import { whatsappChannels } from "@/integrations/wazzup";
import { connectChannel } from "./messages";
import { readState, saveState } from "./settings";

const NAMES = ["WAZZUP_API_TOKEN", "WAZZUP_CHANNEL_ID", "OPENAI_API_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"] as const;

export async function loadKeys() {
  const saved = await readState("keys");
  for (const k of NAMES) if (typeof saved[k] === "string" && saved[k]) process.env[k] = saved[k];
}

// The page shows only a key's last four characters
const tail = (v?: string) => (v ? v.slice(-4) : null);
export const keyInfo = () => ({
  wazzup: tail(process.env.WAZZUP_API_TOKEN),
  openai: tail(process.env.OPENAI_API_KEY),
  telegram: tail(process.env.TELEGRAM_BOT_TOKEN),
  telegramChat: !!process.env.TELEGRAM_CHAT_ID,
});

const deps = { channels: whatsappChannels, checkOpenai: checkKey, connect: connectChannel, telegram: { botName, lastChat, send: tgSend } };

// Nothing is saved unless every key given passes; a new Wazzup key brings its WhatsApp channel and the webhooks,
// a new Telegram token the chat that last wrote /start to its bot (or none yet: the first alert looks again)
export async function saveKeys(k: { wazzup: string; openai: string; telegram?: string }, d = deps) {
  if (!k.wazzup && !k.openai && !k.telegram) return { ok: false as const, error: "Вставьте ключ" };
  const value: Record<string, string> = {};
  let phone: string | null = null;
  if (k.wazzup) {
    let list;
    try {
      list = await d.channels(k.wazzup);
    } catch (e) {
      return { ok: false as const, error: `${e instanceof Error ? e.message : e}. Ничего не сохранено` };
    }
    const ch = list.find((c) => c.state === "active") ?? list[0];
    if (!ch) return { ok: false as const, error: "В аккаунте Wazzup с этим ключом нет канала WhatsApp: подключите номер в кабинете Wazzup" };
    Object.assign(value, { WAZZUP_API_TOKEN: k.wazzup, WAZZUP_CHANNEL_ID: ch.channelId });
    phone = ch.phone;
  }
  if (k.openai) {
    const error = await d.checkOpenai(k.openai);
    if (error) return { ok: false as const, error: `${error}. Ничего не сохранено` };
    value.OPENAI_API_KEY = k.openai;
  }
  let bot = "";
  if (k.telegram) {
    try {
      bot = await d.telegram.botName(k.telegram);
      Object.assign(value, { TELEGRAM_BOT_TOKEN: k.telegram, TELEGRAM_CHAT_ID: (await d.telegram.lastChat(k.telegram)) ?? "" });
    } catch (e) {
      return { ok: false as const, error: `Telegram не принял токен: ${e instanceof Error ? e.message : e}. Ничего не сохранено` };
    }
  }
  await saveState("keys", value);
  Object.assign(process.env, value);
  console.log(`[keys] saved ${Object.keys(value).join(", ")}`);
  const said = [];
  if (k.wazzup) {
    const c = await d.connect();
    said.push(
      c.ok
        ? `Ключ Wazzup сохранён: канал ${phone ?? ""} — ${CHANNEL_STATE[c.state] ?? c.state}, вебхуки подписаны.`
        : `Ключ Wazzup сохранён, но вебхуки не подписаны (${c.error}) — повторите в «Настройки → WhatsApp».`,
    );
  }
  if (k.openai) said.push("Ключ OpenAI сохранён.");
  if (k.telegram) {
    const sent = value.TELEGRAM_CHAT_ID && (await d.telegram.send(k.telegram, value.TELEGRAM_CHAT_ID, "CRM Guldala подключена: сюда придут уведомления о заказах и о чатах, которые бот передал менеджеру.").then(() => true, () => false));
    said.push(
      sent
        ? `Telegram-бот @${bot} сохранён, в чат ушло пробное сообщение.`
        : `Telegram-бот @${bot} сохранён. Напишите ему /start в Telegram (или добавьте его в группу менеджеров) — чат найдётся при первом уведомлении.`,
    );
  }
  return { ok: true as const, message: said.join(" ") };
}
