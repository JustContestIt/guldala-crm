// The journal: what a form leaves in it (unit), and the lines an action or a site request writes (real Postgres)
import { desc, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { describe, expect, it } from "vitest";
import { formDetails } from "./journal";

describe("formDetails", () => {
  it("hides keys and passwords, shortens long texts, names files, drops Next's own fields", () => {
    const fd = new FormData();
    fd.set("wazzup", "abcd1234");
    fd.set("openai", "");
    fd.set("password", "secret");
    fd.set("text", "я".repeat(400));
    fd.set("$ACTION_ID_abc", "");
    fd.set("file", new File(["a,b"], "clients.csv"));
    fd.append("ids", "1");
    fd.append("ids", "2");
    expect(formDetails(fd)).toEqual({
      wazzup: "••• задан",
      openai: "",
      password: "••• задан",
      text: `${"я".repeat(300)}… (400 симв.)`,
      file: "файл clients.csv, 3 байт",
      ids: ["1", "2"],
    });
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("journal lines", async () => {
  const { db } = await import("@/db");
  const { journal } = await import("@/db/schema");
  const { logged, loggedRoute, journalLog } = await import("./journal");
  const last = async (action: string) => (await db.select().from(journal).where(eq(journal.action, action)).orderBy(desc(journal.createdAt)).limit(1))[0];
  const form = (o: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(o)) fd.set(k, v);
    return fd;
  };

  it("an action: the answer, the error, a redirect, a crash", async () => {
    const act = logged("тест: ответ", async (_: null, fd: FormData) => (fd.get("bad") ? { error: "Не так" } : { ok: "Сохранено" }));
    expect(await act(null, form({ id: "42" }))).toEqual({ ok: "Сохранено" });
    expect(await last("тест: ответ")).toMatchObject({ source: "crm", ok: true, result: "Сохранено", details: { id: "42" }, actorId: null });
    await act(null, form({ bad: "1" }));
    expect(await last("тест: ответ")).toMatchObject({ ok: false, result: "Не так" });

    const go = logged("тест: переход", async () => redirect("/orders/1"));
    await expect(go()).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") });
    expect(await last("тест: переход")).toMatchObject({ ok: true, result: "→ /orders/1" });

    const crash = logged("тест: сбой", async () => {
      throw new Error("база недоступна");
    });
    await expect(crash()).rejects.toThrow("база недоступна");
    expect(await last("тест: сбой")).toMatchObject({ ok: false, result: "база недоступна" });
  });

  it("a site request: the body, the visitor's address, the CRM's answer; «Ошибки» finds the refusal", async () => {
    const post = loggedRoute("тест: заказ с сайта", async (req: Request) => {
      const b = (await req.json()) as { phone?: string };
      return b.phone ? Response.json({ ok: true }) : Response.json({ error: "Укажите телефон" }, { status: 400 });
    });
    const req = (body: object) => new Request("http://crm/public/orders", { method: "POST", body: JSON.stringify(body), headers: { "x-forwarded-for": "5.6.7.8, 10.0.0.1" } });
    expect((await post(req({ phone: "+77011111111", prefillToken: "t" }))).status).toBe(200);
    expect(await last("тест: заказ с сайта")).toMatchObject({
      source: "site",
      ok: true,
      result: "200",
      details: { path: "/public/orders", ip: "5.6.7.8", body: { phone: "+77011111111", prefillToken: "••• задан" }, reply: { ok: true } },
    });
    expect((await post(req({}))).status).toBe(400);
    expect(await last("тест: заказ с сайта")).toMatchObject({ ok: false, result: "400: Укажите телефон" });
    const errors = await journalLog({ only: "errors" });
    expect(errors.some((r) => r.entry.action === "тест: заказ с сайта" && r.entry.result === "400: Укажите телефон")).toBe(true);
    expect(errors.every((r) => !r.entry.ok)).toBe(true);
  });
});
