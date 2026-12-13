"use server";

import { eq } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { users } from "@/db/schema";
import { str, type FormState } from "@/lib/form";
import { verifyPassword } from "@/lib/password";
import { makeSession, SESSION_COOKIE, SESSION_DAYS } from "@/lib/session";
import { logged, record } from "@/services/journal";

// shortcut: brute-force guard lives in process memory and resets on restart; fine for one server and two users
const failures = new Map<string, { n: number; until: number }>();
const MAX_TRIES = 5;
const LOCK_MS = 15 * 60_000;

export async function login(_: FormState, fd: FormData): Promise<FormState> {
  const login = str(fd, "login", 100).toLowerCase();
  // «заходили ли в CRM?» (Artyom 27.11.2026): every attempt is a line in «Настройки → Журнал», with the address it came from
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() ?? "";
  const tried = (ok: boolean, result: string, actorId?: string) => record({ source: "login", action: "Вход", actorId, details: { login, ip }, ok, result });
  const f = failures.get(login);
  if (f && f.n >= MAX_TRIES && f.until > Date.now()) {
    await tried(false, "Слишком много попыток: вход закрыт на 15 минут");
    return { error: "Слишком много попыток. Попробуйте через 15 минут." };
  }

  const [u] = await db.select().from(users).where(eq(users.login, login));
  if (!u || !(await verifyPassword(str(fd, "password", 200), u.passwordHash))) {
    failures.set(login, { n: (f && f.until > Date.now() ? f.n : 0) + 1, until: Date.now() + LOCK_MS });
    console.log(`[login] ${login}: неверный логин или пароль`);
    await tried(false, "Неверный логин или пароль");
    return { error: "Неверный логин или пароль" };
  }
  failures.delete(login);
  console.log(`[login] ${login}: вход`);
  await tried(true, "Вошёл", u.id);
  (await cookies()).set(SESSION_COOKIE, makeSession(u.id), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: SESSION_DAYS * 86_400,
    path: "/",
  });
  redirect("/");
}

export const logout = logged("Выход", async () => {
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
});
