// «Настройки → Журнал» (Nikita 13.12.2026): one line for every CRM action, login, site request, server error and background
// failure, kept in the database: the container's own log is lost each time it is recreated.
// Writing never breaks what is being logged: a failed write goes to the server log only.
import { and, desc, eq, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { journal, users } from "@/db/schema";
import { currentUser } from "@/lib/auth";

export const SOURCES = { crm: "CRM", login: "Вход", site: "Сайт", wazzup: "WhatsApp", timer: "Напоминания", telegram: "Telegram", error: "Ошибка сервера" } as const;
export type Source = keyof typeof SOURCES;
type Entry = { source: Source; action: string; actorId?: string | null; details?: Record<string, unknown>; ok: boolean; result?: string; ms?: number };

export async function record(e: Entry) {
  try {
    await db.insert(journal).values({ ...e, result: (e.result ?? "").slice(0, 2000) });
  } catch (err) {
    console.error(`[journal] not written (${e.source}: ${e.action}): ${err}`);
  }
}

// Keys and passwords are never written, only whether one was given; long texts (the bot's rules) keep their start
const SECRET = /password|token|secret|^(wazzup|openai)$/i;
const MAX = 300;
export const clean = (v: unknown): Record<string, unknown> =>
  JSON.parse(
    JSON.stringify(v ?? {}, (k, x) =>
      k && SECRET.test(k) ? (x ? "••• задан" : "") : typeof x === "string" && x.length > MAX ? `${x.slice(0, MAX)}… (${x.length} симв.)` : x,
    ),
  );

// A form as it came, minus Next's own fields; a file by its name and size
export function formDetails(fd: FormData) {
  const out: Record<string, unknown> = {};
  for (const k of new Set(fd.keys())) {
    if (k.startsWith("$ACTION")) continue;
    const vs = fd.getAll(k).map((v) => (typeof v === "string" ? v : `файл ${v.name}, ${v.size} байт`));
    out[k] = vs.length === 1 ? vs[0] : vs;
  }
  return clean(out);
}

// redirect() is an error with the digest "NEXT_REDIRECT;replace;/path;307;" (next/dist/client/components/redirect-error.js)
const redirectTo = (e: unknown) => {
  const d = (e as { digest?: unknown } | null)?.digest;
  return typeof d === "string" && d.startsWith("NEXT_REDIRECT;") ? d.split(";").slice(2, -2).join(";") : null;
};
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// A server action with its line: who, the form, the answer shown or the error, where it led
export function logged<A extends unknown[], R>(action: string, fn: (...a: A) => Promise<R>) {
  return async (...a: A): Promise<R> => {
    const t = Date.now();
    const user = await currentUser().catch(() => null); // before the action: «Выйти» deletes the session
    const fd = a.find((x): x is FormData => x instanceof FormData);
    const details = fd ? formDetails(fd) : a.length ? clean({ args: a }) : {};
    let ok = true;
    let result = "";
    try {
      const r = await fn(...a);
      const s = (r && typeof r === "object" ? r : {}) as { ok?: unknown; error?: unknown; url?: unknown; confirm?: unknown };
      if (typeof s.error === "string" && s.error) [ok, result] = [false, s.error];
      else if (typeof s.confirm === "string") result = `Спросили: ${s.confirm}`; // nothing is saved yet
      else result = typeof s.ok === "string" ? s.ok : typeof s.url === "string" ? s.url : "";
      return r;
    } catch (e) {
      const to = redirectTo(e);
      [ok, result] = to === null ? [false, message(e)] : [true, `→ ${to}`];
      throw e;
    } finally {
      await record({ source: "crm", action, actorId: user?.id, details, ok, result, ms: Date.now() - t });
    }
  };
}

// A request from the site's server with its line: the body, the visitor's address (the site forwards it), the answer
export function loggedRoute<C extends unknown[]>(action: string, fn: (req: Request, ...ctx: C) => Promise<Response>) {
  return async (req: Request, ...ctx: C): Promise<Response> => {
    const t = Date.now();
    const body: unknown = await req
      .clone()
      .json()
      .catch(() => null);
    const details: Record<string, unknown> = { path: new URL(req.url).pathname, ip: req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "" };
    if (body !== null) details.body = body;
    let ok = false;
    let result = "";
    try {
      const res = await fn(req, ...ctx);
      const reply = (await res
        .clone()
        .json()
        .catch(() => null)) as { error?: unknown } | null;
      ok = res.ok;
      if (ok) details.reply = reply;
      result = ok ? String(res.status) : `${res.status}: ${reply?.error ?? ""}`;
      return res;
    } catch (e) {
      result = message(e);
      throw e;
    } finally {
      await record({ source: "site", action, details: clean(details), ok, result, ms: Date.now() - t });
    }
  };
}

export const JOURNAL_FILTERS = ["errors", "crm", "login", "site"] as const;
export type JournalFilter = (typeof JOURNAL_FILTERS)[number];
export const PAGE = 100;

// Newest first, a page of 100: «Ошибки» is every failed line whatever its source
export async function journalLog({ only, page = 0 }: { only?: JournalFilter; page?: number } = {}) {
  const where: SQL | undefined = only === "errors" ? eq(journal.ok, false) : only ? eq(journal.source, only) : undefined;
  return db
    .select({ entry: journal, who: users.name })
    .from(journal)
    .leftJoin(users, eq(users.id, journal.actorId))
    .where(and(where))
    .orderBy(desc(journal.createdAt))
    .limit(PAGE)
    .offset(page * PAGE);
}
