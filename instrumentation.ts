import type { Instrumentation } from "next";

// The CRM's only timer (10.12.2026): every 10 minutes the bookings in their last day get their one reminder
// (services/confirmations.ts sendReminders), tomorrow's pickups and the rest due soon theirs (15.12.2026), and the bot writes
// the follow-ups it agreed on (services/assistant.ts followUps) and picks up chats where a client waits for the manager (waitingClients, 16.12.2026);
// the WhatsApp channel is checked (watchChannel, 18.12.2026)
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // keys saved in «Настройки → Ключи» replace the .env ones before the first request
  const { loadKeys } = await import("@/services/keys");
  await loadKeys().catch((e) => console.error(`[keys] not loaded, the .env ones stay: ${e}`));
  const g = globalThis as { reminders?: ReturnType<typeof setInterval> };
  if (g.reminders) return; // a dev reload registers again
  const { sendReminders, sendPickupReminders, sendBalanceReminders, sendExpiredNotices } = await import("@/services/confirmations");
  const { followUps, waitingClients } = await import("@/services/assistant");
  const { watchChannel } = await import("@/services/messages");
  const { record } = await import("@/services/journal");
  const { techAlert } = await import("@/services/notify");
  // a failed job: its line in the journal and a technical alert; the next good run says it works again
  const job = (action: string, run: () => Promise<unknown>) =>
    run().then(
      () => techAlert(action, null),
      (e) => {
        const result = e instanceof Error ? e.message : String(e);
        console.error(`[reminders] ${action}: ${result}`);
        return Promise.all([record({ source: "timer", action, ok: false, result }), techAlert(action, result)]);
      },
    );
  g.reminders = setInterval(() => {
    job("Напоминания о брони", sendReminders);
    job("Напоминания о вывозе", sendPickupReminders);
    job("Напоминания об остатке", sendBalanceReminders);
    job("Бронь снята", sendExpiredNotices);
    job("Бот пишет первым", followUps);
    job("Клиент ждёт ответа", waitingClients);
    watchChannel().catch((e) => console.error(`[reminders] WhatsApp: ${e}`)); // its own alert: «WhatsApp»
  }, 10 * 60_000);
  g.reminders.unref();
  console.log("[reminders] timer on: every 10 min");
}

// Every server error goes to «Настройки → Журнал» too (13.12.2026): the container's log is lost when it is recreated
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { record } = await import("@/services/journal");
  const { techAlert } = await import("@/services/notify");
  const e = err instanceof Error ? err : new Error(String(err));
  const digest = (err as { digest?: unknown } | null)?.digest;
  // a webhook's address holds its secret: the route's pattern instead
  const path = request.path.startsWith("/webhooks/") ? context.routePath : request.path;
  await techAlert(`Ошибка сервера ${request.method} ${context.routePath}`, e.message);
  await record({
    source: "error",
    action: `${request.method} ${path}`,
    details: { route: context.routePath, type: context.routeType, ...(digest ? { digest: String(digest) } : {}), stack: e.stack?.slice(0, 2000) ?? "" },
    ok: false,
    result: e.message,
  });
};
