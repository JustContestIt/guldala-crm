// What the site reads and writes (site/docs/crm-contract.md). Shapes are the contract's; every number comes
// from the same services and lib/calc the CRM screens use.
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { clients, conversations, orderItems, orders } from "@/db/schema";
import { callbackUrl, paymentProvider } from "@/integrations/payments";
import { availableStems, dueOnline, type TulipType } from "@/lib/calc";
import { almatyDay, dm, hhmm, normalizePhone, PHONE_ERROR, tenge } from "@/lib/format";
import { balanceDue, DEFAULT_SETTINGS, doublePrice, negotiableFrom, pctOptions, prepayDiscountTerms, whiteEvery } from "@/lib/settings";
import { inTurn } from "@/lib/inturn";
import { varietyNames } from "@/lib/slug";
import { orderText } from "@/lib/templates";
import { currentSeason, seasonRules, stockInput, tulips } from "./catalog";
import { orderPlaced } from "./notify";
import { sendMessage, whatsappConversation } from "./messages";
import { createOrder, openOnlinePayment, orderCard, orderView, type Channel, type OrderCardData } from "./orders";

const DAY = 86_400_000;

// GET /public/season/current — the open season as the site shows it: the grid, stock in words
export async function seasonCurrent() {
  const season = await currentSeason();
  if (!season) return null;
  const s = season.settings;
  const [rules, products, input] = await Promise.all([seasonRules(season.id), tulips(), stockInput(season.id)]);
  const free = availableStems(input);
  const manyAbove = s.stock_many_above_stems ?? DEFAULT_SETTINGS.stock_many_above_stems;
  const off = prepayDiscountTerms(s);

  return {
    season: {
      id: season.id,
      name: season.name,
      saleOpen: season.status === "open",
      peakDate: season.peakDate,
      pickupFrom: season.pickupFrom,
      pickupTo: season.pickupTo,
      peakHoursFrom: s.peak_hours_from,
      packSize: s.pack_size, // the site counts and writes its pack and minimum from here (review 09.11.2026, К9)
      minStems: s.min_order_stems,
      discount: { pct: off.pct, minDays: off.days }, // 100 % prepayment at least minDays before pickup: pct off (Ц2)
      negotiableFrom: negotiableFrom(s), // from this many flowers the price is agreed with Tatiana, 0 = never (27.11.2026)
      doublePrice: doublePrice(s), // a double costs this at any order size; 0 = by priceGrid like a classic (09.12.2026)
      whiteEvery: whiteEvery(s), // one pack of white per this many packs of the order, 0 = no limit (client 17.12.2026)
      prepayments: pctOptions(s).filter((p) => p > 0), // the % the client picks at checkout, 20…100 (client 17.12.2026); 0 is the manager's
      balanceDue: balanceDue(s), // YYYY-MM-DD the rest is paid by, null = at pickup (call 14.12.2026)
      stockManyAbove: manyAbove, // «Ограниченное количество» tells «меньше N шт» on a tap, never the exact number (Nikita 15.12.2026)
      onlinePay: !!paymentProvider(), // «pay now» = a card on the order page, not a Kaspi invoice (spec §20)
    },
    asOf: new Date().toISOString(),
    // the classic's price for any prepayment, by the size of the whole order (27.11.2026); doubles: season.doublePrice
    priceGrid: rules.map((r) => ({ periodEnd: r.dateTo, minStems: r.minStems, pricePerStem: r.pricePerStem })),
    stock: products
      .filter((p) => p.isActive)
      .map((p) => {
        const n = Math.max(0, free.get(p.id) ?? 0);
        const packs = Math.floor(n / p.packSize);
        return {
          productId: p.id,
          number: p.number, // the catalog number, «09 Strong Love» (management 15.12.2026)
          color: p.color ?? "",
          type: p.tulipType as TulipType,
          // «В наличии» above 2 000, «Ограниченное количество» down to one pack, less than a pack can't be ordered (client 12.12.2026)
          status: packs === 0 ? "none" : n > manyAbove ? "many" : "few",
          maxPacks: packs,
          // «Сорта внутри» of the Склад: a name the site doesn't know yet is sold there at once in this line (Nikita 10.12.2026)
          varieties: varietyNames(p.varieties),
        };
      }),
    // the PDF catalog's list: every variety with a number, on sale or not; stock never changes it (Nikita 15.12.2026)
    catalog: products
      .filter((p) => p.number !== null)
      .map((p) => ({ number: p.number!, name: p.name, color: p.color ?? "", type: p.tulipType as TulipType, varieties: varietyNames(p.varieties) })),
  };
}

export type SiteOrder = {
  items: { productId: string; packs: number }[];
  prepaymentPct: number;
  payNow?: boolean; // С9: the client pays the prepayment now: «Бронь» at once, a Kaspi invoice awaited or a card on the order page; otherwise «Новый»
  pickupDate: string;
  pickupSlot: string; // "08:00–12:00": the CRM keeps the start as pickup_time
  pickupMethod: string;
  storage: boolean;
  client: { company: string; name: string; phone: string; email?: string; legalType: string; bin: string; orgName: string };
  comment: string;
  prefillToken: string;
};

// POST /public/orders: the client's order through services/orders, then `booking` to the client and a line for Tatiana.
// The WhatsApp assistant books the same way (spec §19), with channel = whatsapp.
export async function createSiteOrder(o: SiteOrder, channel: Channel = "site") {
  const slot = /^(\d{2}:\d{2})/.exec(o.pickupSlot)?.[1] ?? null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.pickupDate) || !slot) return { ok: false as const, error: "Укажите дату и время выдачи" };
  const phone = normalizePhone(o.client.phone) ?? "";
  // one phone's orders one after another, so a repeat sees the first one
  return inTurn(`order:${phone}`, async () => {
    const before = await placedBefore(phone, o);
    if (before.repeat) return placed((await orderCard(before.repeat))!, true);
    if (before.waiting.length >= MAX_WAITING)
      return {
        ok: false as const,
        error: `У вас уже ${before.waiting.length} заказа ждут подтверждения менеджера: ${before.waiting.join(", ")}. Новый можно оформить после подтверждения, изменить эти — написав нам в WhatsApp.`,
      };
    return place(o, channel, slot);
  });
}

const MAX_WAITING = 2; // «Новый» orders of one client at once (16.12.2026): nobody books the whole warehouse with unconfirmed orders

// The client's same order again within half an hour («оформите» to the bot 30 s after it placed the order, a double click on the site) is the first one,
// answered again without a second order (16.12.2026). Lines compare by variety and packs, in any order
const linesKey = (ls: { productId: string; packs: number }[]) => {
  const m = new Map<string, number>();
  for (const l of ls) if (l.packs > 0) m.set(l.productId, (m.get(l.productId) ?? 0) + l.packs);
  return [...m]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([id, n]) => `${id}:${n}`)
    .join(",");
};

async function placedBefore(phone: string, o: SiteOrder) {
  const recent = sql<boolean>`${orders.createdAt} > now() - interval '30 minutes'`;
  const mine = await db
    .select({ id: orders.id, number: orders.number, status: orders.status, pickupDate: orders.pickupDate, recent })
    .from(orders)
    .innerJoin(clients, eq(clients.id, orders.clientId))
    .where(and(eq(clients.phone, phone), inArray(orders.status, ["new", "confirmed"]))) // a lapsed booking ordered anew is a new order
    .orderBy(orders.createdAt);
  const same = mine.filter((r) => r.recent && r.pickupDate === o.pickupDate);
  const items = same.length
    ? await db
        .select({ orderId: orderItems.orderId, productId: orderItems.productId, packs: orderItems.qtyPacks })
        .from(orderItems)
        .where(inArray(orderItems.orderId, same.map((r) => r.id)))
    : [];
  const want = linesKey(o.items);
  return {
    repeat: same.find((r) => linesKey(items.filter((i) => i.orderId === r.id)) === want)?.id,
    waiting: mine.filter((r) => r.status === "new").map((r) => r.number),
  };
}

const placed = (card: OrderCardData, repeat: boolean) => ({
  ok: true as const,
  repeat, // the same order came again: nothing new was created or sent
  orderNumber: card.order.number,
  token: card.order.publicToken,
  holdUntil: card.order.holdUntil,
  total: card.order.total,
  prepaymentAmount: card.money.prepayment,
  pricesLockedAt: card.order.priceLockedAt,
});

async function place(o: SiteOrder, channel: Channel, slot: string) {
  // no BIN field in clients (spec §6): who the invoice is for travels in the comment. Since the call of 14.12.2026 a legal
  // entity gives only its name («legal» from the site, «ip» / «too» from the bot); the manager asks the rest herself
  const { legalType: t, orgName, bin } = o.client;
  const kind = t === "ip" ? "ИП" : t === "too" ? "ТОО" : "юр. лицо";
  const name = t === "ip" || t === "too" ? orgName.replace(new RegExp(`^${kind}\\s+`, "i"), "") : orgName; // the line says «ИП» itself
  const legal = t === "person" ? "Счёт на физ. лицо" : t ? `Счёт на ${kind}${name ? ` «${name}»` : ""}${bin ? `, БИН ${bin}` : ""}` : "";
  const r = await createOrder(
    {
      phone: o.client.phone,
      name: o.client.name,
      company: o.client.company,
      lines: o.items.map((i) => ({ productId: i.productId, qtyPacks: i.packs })),
      pct: o.prepaymentPct,
      pickupDate: o.pickupDate,
      pickupTime: slot,
      pickupMethod: o.pickupMethod === "delivery" ? "delivery" : "self_pickup",
      storage: o.storage,
      commentClient: [legal, o.comment].filter(Boolean).join("\n"),
      commentInternal: "",
      channel,
      createdBy: "client",
      prefillToken: o.prefillToken || null,
      email: o.client.email,
      start: o.payNow ? (paymentProvider() ? "hold" : "invoice") : undefined,
    },
    null,
  );
  if (!r.ok) return r;
  const card = (await orderCard(r.id))!;
  const sent = await sendMessage({ phone: card.client.phone, text: orderText("booking", orderView(card)), templateKey: "booking", orderId: r.id }, null);
  console.log(`[${channel}] заказ ${r.number} (${r.status}) от ${card.client.phone}, ${tenge(card.order.total)}; booking: ${sent.ok ? sent.provider : sent.error}`);
  await orderPlaced(card, channel, o.client); // the manager's Telegram alert (14.12.2026)
  return placed(card, false);
}

// GET /public/orders/{token}: the client's order page; opening it reprices an unlocked order like the CRM card does
const cardByToken = async (token: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(token)) return null;
  const [row] = await db.select({ id: orders.id }).from(orders).where(eq(orders.publicToken, token));
  return row ? orderCard(row.id) : null;
};

export async function orderByToken(token: string) {
  const card = await cardByToken(token);
  if (!card) return null;
  const { order: o, items, payments, events, money: m } = card;
  const view = orderView(card);
  const invoice = payments.find((p) => p.status === "pending" && (p.method === "kaspi_invoice" || p.method === "online"));
  const eventType = (e: (typeof events)[number]["e"]) => {
    const p = e.payload as { created?: boolean; status?: string; method?: string };
    if (e.type === "status_change") return p.created ? "created" : e.toStatus;
    if (e.type === "payment") return p.status === "pending" ? (p.method === "online" ? null : "invoice") : p.status === "paid" ? "paid" : null;
    return null;
  };
  return {
    orderNumber: o.number,
    status: o.status,
    asOf: new Date().toISOString(), // the CRM's clock, so «days left» doesn't depend on the visitor's
    holdUntil: view.holdUntil,
    prepaymentPct: o.prepaymentPct,
    prepayOff: view.prepayOff, // the prices below are this % off for a 100 % prepayment (review 12.11.2026, Ц4)
    items: items.map((i) => ({ productId: i.productId, color: i.color ?? "", type: i.tulipType, packs: i.qtyPacks, stems: i.qtyStems, pricePerStem: i.unitPrice, sum: i.lineTotal })),
    storageFee: o.storageFee,
    storageDays: view.storageDays,
    total: o.total,
    paid: m.paid,
    prepaymentDue: m.prepaymentDue,
    invoice: invoice ? { provider: invoice.method === "online" ? ("online" as const) : ("kaspi" as const), amount: invoice.amount, expiresAt: null } : null,
    payOnline: view.payUrl ? dueOnline(o.status, m) : 0, // the card button's sum (spec §20); 0 = no button
    pickup: { date: o.pickupDate, slot: hhmm(o.pickupTime), method: o.pickupMethod === "delivery" ? "delivery" : "self", storage: o.storageRequested },
    events: events
      .map(({ e }) => ({ at: e.createdAt.toISOString(), type: eventType(e) }))
      .filter((e): e is { at: string; type: string } => !!e.type)
      .reverse(), // the card lists newest first; the site tells the story in order
  };
}

// POST /public/orders/{token}/pay: a fresh link to the acquirer's page for what is due now (spec §20).
// The link comes first, outside the order's lock; openOnlinePayment then checks the sum again under it.
export async function payOrder(token: string) {
  const provider = paymentProvider();
  if (!provider) return { ok: false as const, error: "Оплата картой не подключена" };
  const card = await cardByToken(token);
  if (!card) return { ok: false as const, error: "Заказ не найден" };
  const { order: o, client } = card;
  const amount = orderView(card).payUrl ? dueOnline(o.status, card.money) : 0;
  if (!amount) return { ok: false as const, error: "Сейчас оплачивать нечего" };
  let link: { ref: string; url: string };
  try {
    link = await provider.createLink({
      orderNumber: o.number,
      amount,
      phone: client.phone,
      email: client.email,
      description: `Guldala Tulpan, заказ ${o.number}`,
      returnUrl: `${process.env.SITE_URL ?? ""}/o/${o.publicToken}`,
      callbackUrl: callbackUrl(),
    });
  } catch (e) {
    console.error(`[payments:${provider.name}] ${o.number}: ${e}`);
    return { ok: false as const, error: "Оплата картой сейчас не работает — попробуйте позже или напишите нам" };
  }
  const r = await openOnlinePayment(o.id, link.ref, amount);
  return r.ok ? { ok: true as const, url: link.url } : r;
}

// «Ссылка для заказа»: a fresh token on the client's WhatsApp dialog, 30 days (spec §14, conversations.prefill_token)
export async function createPrefill(phone: string) {
  const p = normalizePhone(phone);
  if (!p) return { ok: false as const, error: PHONE_ERROR };
  const token = crypto.randomUUID();
  await whatsappConversation(p, { prefillToken: token, prefillTokenAt: new Date() });
  // UTM tags: Metrica counts these visits as WhatsApp (bot and manager alike), not as l.wl.co; the token first, so a
  // full stop the bot puts after the link spoils only the tag
  return { ok: true as const, url: `${process.env.SITE_URL ?? ""}/tulpan/sorta?c=${token}&utm_source=whatsapp&utm_medium=chat` };
}

export const siteTakes = (phone: string) => phone.startsWith("+77");

// GET /public/prefill/{token}: contacts for the site's form; null = unknown or older than 30 days
export async function prefill(token: string) {
  const [row] = await db
    .select({ name: clients.name, company: clients.company, phone: clients.phone })
    .from(conversations)
    .innerJoin(clients, eq(clients.id, conversations.clientId))
    .where(and(eq(conversations.prefillToken, token), gt(conversations.prefillTokenAt, new Date(Date.now() - 30 * DAY))));
  // the site's phone field takes +7 7… only and would squeeze another number into that mask
  return row ? { client: { name: row.name, company: row.company ?? "", phone: siteTakes(row.phone) ? row.phone : "" } } : null;
}

const SEGMENT = {
  private: { type: "private", label: "частный интерьер" },
  office: { type: "other", label: "офис" },
  horeca: { type: "other", label: "HoReCa" },
  designer: { type: "landscaper", label: "прайс для дизайнера" },
} as const;
export type Segment = keyof typeof SEGMENT;

// POST /public/leads and /public/designer-price: no leads table (spec §6) — a client with a dated note
export async function recordLead(l: { segment: Segment; phone: string; company: string; message: string }) {
  const phone = normalizePhone(l.phone);
  if (!phone) return { ok: false as const, error: PHONE_ERROR };
  const note = [`${dm(almatyDay(new Date()))} Botanica, ${SEGMENT[l.segment].label}`, l.company, l.message].filter(Boolean).join(", ");
  await db
    .insert(clients)
    .values({ phone, company: l.company || null, clientType: SEGMENT[l.segment].type, source: "inbound_message", notes: note })
    .onConflictDoUpdate({
      target: clients.phone,
      set: { company: sql`coalesce(excluded.company, ${clients.company})`, notes: sql`concat_ws(E'\n', nullif(${clients.notes}, ''), excluded.notes)` },
    });
  console.log(`[site] лид: ${note}, ${phone}`);
  return { ok: true as const };
}
