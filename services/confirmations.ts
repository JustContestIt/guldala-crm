// What the client hears by itself, with a line in the order journal either way: the confirmation by e-mail
// (review 09.11.2026, К23, С10; the letter of lib/letters.ts through integrations/mail) and the WhatsApp message
// after the manager's step, and the reminder before a booking runs out (10.12.2026)
import { after } from "next/server";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { orderEvents, orders } from "@/db/schema";
import { sendMail } from "@/integrations/mail";
import type { Status } from "@/lib/calc";
import { confirmationLetter, LETTER_STATUSES } from "@/lib/letters";
import { orderText } from "@/lib/templates";
import { sendMessage } from "./messages";
import { orderCard, orderView, totalsByPct, type Actor } from "./orders";
import { letterPdf } from "./pdf";
import { SITE_PCTS } from "./public";

// The letter for the order as it stands, or why there is none; the PDF of the order card is the same text
export async function confirmationOf(orderId: string) {
  const card = await orderCard(orderId);
  if (!card) return { ok: false as const, error: "Заказ не найден" };
  const { order: o, client } = card;
  if (!LETTER_STATUSES.includes(o.status)) return { ok: false as const, error: "Письмо уходит для заявки, брони и оплаченного заказа" };
  const letter = confirmationLetter({
    ...orderView(card),
    name: client.name,
    status: o.status,
    options: o.status === "confirmed" ? await totalsByPct(card, SITE_PCTS) : [],
    url: `${process.env.SITE_URL ?? ""}/o/${o.publicToken}`,
  });
  return { ok: true as const, card, letter, filename: `Guldala-${o.number}.pdf` };
}

export async function sendConfirmation(orderId: string, actor: Actor | null) {
  const c = await confirmationOf(orderId);
  if (!c.ok) return c;
  const { subject, text, html } = c.letter;
  const to = c.card.client.email;
  if (!to) return { ok: false as const, error: "У клиента нет почты: добавьте её в карточке клиента" };
  const event = (type: "message_sent" | "notification", payload: Record<string, unknown>) =>
    db.insert(orderEvents).values({ orderId, type, payload, actorType: actor ? "user" : "system", actorId: actor?.id ?? null });
  // the letter goes even if the PDF couldn't be made: the text is all in it
  const pdf = await letterPdf(subject, text).catch((e) => void console.error(`[mail] ${orderId}: PDF не собран: ${e}`));
  try {
    const { provider } = await sendMail({ to, subject, text, html, attachments: pdf ? [{ filename: c.filename, content: pdf }] : [] });
    await event("message_sent", { template: "mail", to, provider, pdf: !!pdf });
    return { ok: true as const, to };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await event("notification", { template: "mail", to, error });
    return { ok: false as const, error: `Письмо не ушло: ${error}` };
  }
}

// Inside a request the sending waits for the response, so the button doesn't wait for Wazzup or the mail server;
// outside one (tests, scripts, the timer) it goes right away
async function later(send: () => Promise<unknown>) {
  const run = () => send().catch((e) => console.error(`[notify] ${e}`));
  try {
    after(run);
  } catch {
    await run();
  }
}

// The order as it stands, or the reminder, to the client's WhatsApp from the CRM itself
export async function tellClient(orderId: string, template: "booking" | "payment_reminder" = "booking") {
  const card = await orderCard(orderId);
  if (!card) return;
  return sendMessage({ phone: card.client.phone, text: orderText(template, orderView(card)), templateKey: template, orderId }, null);
}

export const tellLater = (orderId: string) => later(() => tellClient(orderId));

// К23: the letter goes by itself when a request comes in (П2, 12.11.2026) and when the order becomes «Бронь» or
// «Предоплачен». No e-mail (the WhatsApp assistant's orders): no letter, nothing logged.
// WhatsApp (10.12.2026): only a step on an order the client already has, so they hear that the manager confirmed the
// booking or took the money. A new order writes its `booking` itself (createSiteOrder) or the manager sends it from «Вручную»
export async function notifyOnStatus(orderId: string, from: Status | null, to: Status) {
  const created = from === null && to === "new";
  if (from === to || !(created || to === "confirmed" || to === "prepaid")) return;
  await later(async () => {
    if (from !== null) await tellClient(orderId).catch((e) => console.error(`[whatsapp] ${orderId}: ${e}`));
    await sendConfirmation(orderId, null);
  });
}

const HOUR = 3_600_000;

// One reminder per booking (10.12.2026), by the timer of instrumentation.ts: in its last day, in the daytime, while the
// prepayment is still due. A try since the booking was confirmed counts whether it was sent or failed, and so does the
// manager's own «Напомнить о предоплате»: the client isn't written to twice, and a prolonged booking isn't reminded again
export async function sendReminders(now = new Date()) {
  const hour = (now.getUTCHours() + 5) % 24; // Almaty is UTC+5 all year
  if (hour < 9 || hour >= 21) return 0;
  const due = await db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.status, "confirmed"),
        gt(orders.holdUntil, now),
        lt(orders.holdUntil, new Date(now.getTime() + 24 * HOUR)),
        sql`not exists (select 1 from order_events e where e.order_id = ${orders.id} and e.payload->>'template' = 'payment_reminder'
          and e.created_at > coalesce(${orders.confirmedAt}, ${orders.createdAt}))`,
      ),
    );
  for (const o of due) await tellClient(o.id, "payment_reminder");
  return due.length;
}
