// «Настройки → Ключи» (Nikita 12.12.2026): the owner pastes the Wazzup and OpenAI keys in the CRM instead of the server's .env.
// A key is checked with its service first, kept in app_state "keys" and copied into process.env, where every reader
// already looks; instrumentation.ts copies them again at start, so a key saved here wins over the .env one.
// shortcut: plain text in the database and its dumps, as in the .env file; encrypt if the dumps ever leave the team
import { CHANNEL_STATE } from "@/integrations/messaging";
import { checkKey } from "@/integrations/openai";
import { whatsappChannels } from "@/integrations/wazzup";
import { connectChannel } from "./messages";
import { readState, saveState } from "./settings";

const NAMES = ["WAZZUP_API_TOKEN", "WAZZUP_CHANNEL_ID", "OPENAI_API_KEY"] as const;

export async function loadKeys() {
  const saved = await readState("keys");
  for (const k of NAMES) if (typeof saved[k] === "string" && saved[k]) process.env[k] = saved[k];
}

// The page shows only a key's last four characters
const tail = (v?: string) => (v ? v.slice(-4) : null);
export const keyInfo = () => ({ wazzup: tail(process.env.WAZZUP_API_TOKEN), openai: tail(process.env.OPENAI_API_KEY) });

const deps = { channels: whatsappChannels, checkOpenai: checkKey, connect: connectChannel };

// Nothing is saved unless every key given passes; a new Wazzup key brings its WhatsApp channel and the webhooks
export async function saveKeys(k: { wazzup: string; openai: string }, d = deps) {
  if (!k.wazzup && !k.openai) return { ok: false as const, error: "Вставьте ключ" };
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
  return { ok: true as const, message: said.join(" ") };
}
