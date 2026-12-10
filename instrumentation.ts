// The CRM's only timer (10.12.2026): every 10 minutes the bookings in their last day get their one reminder
// (services/confirmations.ts sendReminders)
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const g = globalThis as { reminders?: ReturnType<typeof setInterval> };
  if (g.reminders) return; // a dev reload registers again
  const { sendReminders } = await import("@/services/confirmations");
  g.reminders = setInterval(() => sendReminders().catch((e) => console.error(`[reminders] ${e}`)), 10 * 60_000);
  g.reminders.unref();
  console.log("[reminders] timer on: every 10 min");
}
