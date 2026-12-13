import type { Instrumentation } from "next";

// The CRM's only timer (10.12.2026): every 10 minutes the bookings in their last day get their one reminder
// (services/confirmations.ts sendReminders)
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // keys saved in «Настройки → Ключи» replace the .env ones before the first request
  const { loadKeys } = await import("@/services/keys");
  await loadKeys().catch((e) => console.error(`[keys] not loaded, the .env ones stay: ${e}`));
  const g = globalThis as { reminders?: ReturnType<typeof setInterval> };
  if (g.reminders) return; // a dev reload registers again
  const { sendReminders } = await import("@/services/confirmations");
  const { record } = await import("@/services/journal");
  g.reminders = setInterval(
    () =>
      sendReminders().catch((e) => {
        console.error(`[reminders] ${e}`);
        return record({ source: "timer", action: "Напоминания о брони", ok: false, result: e instanceof Error ? e.message : String(e) });
      }),
    10 * 60_000,
  );
  g.reminders.unref();
  console.log("[reminders] timer on: every 10 min");
}

// Every server error goes to «Настройки → Журнал» too (13.12.2026): the container's log is lost when it is recreated
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { record } = await import("@/services/journal");
  const e = err instanceof Error ? err : new Error(String(err));
  const digest = (err as { digest?: unknown } | null)?.digest;
  // a webhook's address holds its secret: the route's pattern instead
  const path = request.path.startsWith("/webhooks/") ? context.routePath : request.path;
  await record({
    source: "error",
    action: `${request.method} ${path}`,
    details: { route: context.routePath, type: context.routeType, ...(digest ? { digest: String(digest) } : {}), stack: e.stack?.slice(0, 2000) ?? "" },
    ok: false,
    result: e.message,
  });
};
