// Integration: «Настройки → Ключи» against real Postgres (TEST_DATABASE_URL); Wazzup and OpenAI are stubs
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const enabled = !!process.env.TEST_DATABASE_URL;
const NAMES = ["WAZZUP_API_TOKEN", "WAZZUP_CHANNEL_ID", "OPENAI_API_KEY"];

describe.skipIf(!enabled)("keys", async () => {
  const { db } = await import("@/db");
  const keys = await import("./keys");
  const ours: { channelId: string; state: string; phone: string | null } = { channelId: "c1", state: "active", phone: "+77751114447" };
  const deps = (channels: (typeof ours)[], openaiError: string | null = null) => ({
    channels: async () => channels,
    checkOpenai: async () => openaiError,
    connect: async () => ({ ok: true as const, state: "active" }),
  });
  const env = () => NAMES.map((k) => process.env[k]);

  beforeEach(async () => {
    await db.execute(sql`truncate app_state`);
    for (const k of NAMES) vi.stubEnv(k, "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("saves only checked keys, shows their tails and puts them over the .env ones after a restart", async () => {
    expect(await keys.saveKeys({ wazzup: "wz-1234", openai: "sk-bad" }, deps([ours], "OpenAI не принял ключ"))).toMatchObject({ ok: false });
    expect(await keys.saveKeys({ wazzup: "wz-1234", openai: "" }, deps([]))).toMatchObject({ ok: false, error: expect.stringContaining("нет канала WhatsApp") });
    expect(env()).toEqual(["", "", ""]);

    const r = await keys.saveKeys({ wazzup: "wz-1234", openai: "sk-proj-abcd" }, deps([{ channelId: "c0", state: "init", phone: null }, ours]));
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("+77751114447") });
    expect(env()).toEqual(["wz-1234", "c1", "sk-proj-abcd"]); // the active channel, not the first
    expect(keys.keyInfo()).toEqual({ wazzup: "1234", openai: "abcd" });

    for (const k of NAMES) vi.stubEnv(k, "from-env"); // a restart: the .env values come first
    await keys.loadKeys();
    expect(env()).toEqual(["wz-1234", "c1", "sk-proj-abcd"]);

    await keys.saveKeys({ wazzup: "", openai: "sk-next-9999" }, deps([]));
    expect(env()).toEqual(["wz-1234", "c1", "sk-next-9999"]); // an empty field keeps its key
  });
});
