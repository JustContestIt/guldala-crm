// Telegram Bot API for the manager's alerts (Nikita 14.12.2026): handoffs and new orders, never every message.
// The owner makes a bot in @BotFather, pastes its token in «Настройки → Ключи» and writes /start to it (or adds it to a group)
async function api(token: string, method: string, body: Record<string, unknown> = {}) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000), // a site order waits for it
  });
  const j = (await r.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; description?: string; parameters?: { migrate_to_chat_id?: number } };
  // migrateTo: the group was made a supergroup and has a new id
  if (!j.ok) throw Object.assign(new Error(j.description ?? `Telegram ответил ${r.status}`), { migrateTo: j.parameters?.migrate_to_chat_id });
  return j.result;
}

// The bot's @name: a wrong token fails here
export const botName = async (token: string) => ((await api(token, "getMe")) as { username: string }).username;

// The chat that last wrote to the bot (/start in a private chat or a group); null until someone writes
export async function lastChat(token: string) {
  const updates = (await api(token, "getUpdates")) as { message?: { chat: { id: number }; migrate_to_chat_id?: number }; my_chat_member?: { chat: { id: number } } }[];
  // the old group's last word after it became a supergroup is «moved to <new id>»
  const chats = updates.map((u) => u.message?.migrate_to_chat_id ?? (u.message ?? u.my_chat_member)?.chat.id).filter((id) => id != null);
  return chats.length ? String(chats.at(-1)) : null;
}

export const tgSend = (token: string, chatId: string, text: string) => api(token, "sendMessage", { chat_id: chatId, text, link_preview_options: { is_disabled: true } });
