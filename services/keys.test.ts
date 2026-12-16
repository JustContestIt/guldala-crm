// Integration: «Настройки → Ключи» against real Postgres (TEST_DATABASE_URL); Wazzup and OpenAI are stubs
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const enabled = !!process.env.TEST_DATABASE_URL;
const NAMES = ["WAZZUP_API_TOKEN", "WAZZUP_CHANNEL_ID", "OPENAI_API_KEY"];
const TG = ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"];

describe.skipIf(!enabled)("keys", async () => {
  const { db } = await import("@/db");
  const keys = await import("./keys");
  const ours: { channelId: string; state: string; phone: string | null } = { channelId: "c1", state: "active", phone: "+77751114447" };
  const tgSent: string[] = [];
  const telegram = (chat: string | null, bad = false) => ({
    botName: async () => {
      if (bad) throw new Error("Unauthorized");
      return "guldala_crm_bot";
    },
    lastChat: async () => chat,
    send: async (_t: string, c: string, text: string) => void tgSent.push(`${c}: ${text}`),
  });
  const deps = (channels: (typeof ours)[], openaiError: string | null = null, tg = telegram(null)) => ({
    channels: async () => channels,
    checkOpenai: async () => openaiError,
    connect: async () => ({ ok: true as const, state: "active" }),
    telegram: tg,
  });
  const env = () => NAMES.map((k) => process.env[k]);

  beforeEach(async () => {
    await db.execute(sql`truncate app_state`);
    for (const k of [...NAMES, ...TG]) vi.stubEnv(k, "");
    tgSent.length = 0;
  });
  afterEach(() => vi.unstubAllEnvs());

  it("saves only checked keys, shows their tails and puts them over the .env ones after a restart", async () => {
    expect(await keys.saveKeys({ wazzup: "wz-1234", openai: "sk-bad" }, deps([ours], "OpenAI не принял ключ"))).toMatchObject({ ok: false });
    expect(await keys.saveKeys({ wazzup: "wz-1234", openai: "" }, deps([]))).toMatchObject({ ok: false, error: expect.stringContaining("нет канала WhatsApp") });
    expect(env()).toEqual(["", "", ""]);

    const r = await keys.saveKeys({ wazzup: "wz-1234", openai: "sk-proj-abcd" }, deps([{ channelId: "c0", state: "init", phone: null }, ours]));
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("+77751114447") });
    expect(env()).toEqual(["wz-1234", "c1", "sk-proj-abcd"]); // the active channel, not the first
    expect(keys.keyInfo()).toMatchObject({ wazzup: "1234", openai: "abcd", telegram: null });

    for (const k of NAMES) vi.stubEnv(k, "from-env"); // a restart: the .env values come first
    await keys.loadKeys();
    expect(env()).toEqual(["wz-1234", "c1", "sk-proj-abcd"]);

    await keys.saveKeys({ wazzup: "", openai: "sk-next-9999" }, deps([]));
    expect(env()).toEqual(["wz-1234", "c1", "sk-next-9999"]); // an empty field keeps its key
  });

  it("a Telegram token: checked with getMe, the chat that wrote /start kept and greeted; none yet — the first alert looks again", async () => {
    expect(await keys.saveKeys({ wazzup: "", openai: "", telegram: "123:bad" }, deps([], null, telegram(null, true)))).toMatchObject({ ok: false, error: expect.stringContaining("Unauthorized") });
    expect(process.env.TELEGRAM_BOT_TOKEN).toBe("");

    const r = await keys.saveKeys({ wazzup: "", openai: "", telegram: "123:good" }, deps([], null, telegram(null)));
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("Напишите ему /start") });
    expect(keys.keyInfo()).toMatchObject({ telegram: "good", telegramChat: false });

    const { notifyManager } = await import("./notify");
    const send = vi.fn(async () => undefined);
    expect(await notifyManager("Новый заказ", "текст", { send, find: async () => null })).toBe(false); // nobody wrote /start yet
    expect(await notifyManager("Новый заказ", "текст", { send, find: async () => "-100777" })).toBe(true);
    expect(send).toHaveBeenCalledWith("123:good", "-100777", "текст");
    expect(process.env.TELEGRAM_CHAT_ID).toBe("-100777");
    vi.stubEnv("TELEGRAM_CHAT_ID", "");
    await keys.loadKeys(); // kept for the next start
    expect(process.env.TELEGRAM_CHAT_ID).toBe("-100777");

    // the group became a supergroup: Telegram names the new id once, the alert goes there and it is kept
    const moved = vi.fn(async (_t: string, chat: string) => {
      if (chat === "-100777") throw Object.assign(new Error("Bad Request: group chat was upgraded to a supergroup chat"), { migrateTo: -1009999 });
    });
    expect(await notifyManager("Новый заказ", "текст", { send: moved, find: async () => null })).toBe(true);
    expect(moved).toHaveBeenLastCalledWith("123:good", "-1009999", "текст");
    vi.stubEnv("TELEGRAM_CHAT_ID", "");
    await keys.loadKeys();
    expect(process.env.TELEGRAM_CHAT_ID).toBe("-1009999");

    const again = await keys.saveKeys({ wazzup: "", openai: "", telegram: "456:next" }, deps([], null, telegram("42")));
    expect(again).toMatchObject({ ok: true, message: expect.stringContaining("@guldala_crm_bot сохранён, в чат ушло пробное сообщение") });
    expect(tgSent).toEqual([expect.stringMatching(/^42: CRM Guldala подключена/)]);
  });
});
