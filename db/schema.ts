// Data model of spec §6, stages 0–2, E. Columns are snake_case in the DB (casing option), camelCase here.
// Botanica projects, Telegram and PIN fields arrive with their stages (6, 4).
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  time,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import type { ModelReply } from "@/integrations/openai";
import type { SeasonSettings } from "@/lib/settings";

const id = () => uuid().primaryKey().defaultRandom();
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const userRole = pgEnum("user_role", ["owner", "operator"]);
export const clientType = pgEnum("client_type", ["new", "flower_shop", "reseller", "landscaper", "corporate", "greenhouse", "private", "other"]);
export const clientSource = pgEnum("client_source", ["order", "inbound_message", "import", "manual"]);
export const seasonStatus = pgEnum("season_status", ["planning", "open", "closed"]);
export const productLine = pgEnum("product_line", ["tulpan", "botanica"]);
export const tulipType = pgEnum("tulip_type", ["classic", "double"]);
export const productUnit = pgEnum("product_unit", ["stem", "piece"]);
export const orderStatus = pgEnum("order_status", ["new", "confirmed", "prepaid", "ready", "issued", "expired", "cancelled"]);
export const orderChannel = pgEnum("order_channel", ["site", "whatsapp", "instagram", "telegram", "phone", "in_person"]);
export const orderCreatedBy = pgEnum("order_created_by", ["client", "operator"]);
export const pickupMethod = pgEnum("pickup_method", ["self_pickup", "delivery"]); // delivery: by Yandex, priced apart (review 12.11.2026, С3)
export const paymentKind = pgEnum("payment_kind", ["prepayment", "balance", "refund"]);
// online: the client paid on the acquirer's page by a link from the site (spec §20, integrations/payments.ts)
export const paymentMethod = pgEnum("payment_method", ["kaspi_invoice", "cash", "bank_transfer", "online", "kaspi_qr", "kaspi_transfer"]);
export const paymentStatus = pgEnum("payment_status", ["pending", "paid", "cancelled"]);
export const eventType = pgEnum("event_type", ["status_change", "payment", "edit", "note", "notification", "stock", "message_sent"]);
export const actorType = pgEnum("actor_type", ["user", "system", "client"]);
export const messageChannel = pgEnum("message_channel", ["whatsapp", "telegram", "instagram"]);
export const messageDirection = pgEnum("message_direction", ["in", "out"]);
export const messageAuthor = pgEnum("message_author", ["client", "operator", "system", "assistant"]);
export const messageStatus = pgEnum("message_status", ["draft", "queued", "sent", "delivered", "read", "error"]);

export const users = pgTable("users", {
  id: id(),
  name: text().notNull(),
  role: userRole().notNull(),
  login: text().notNull().unique(),
  passwordHash: text().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const clients = pgTable("clients", {
  id: id(),
  phone: text().notNull().unique(),
  name: text().notNull().default(""),
  company: text(),
  email: text(), // the order confirmation goes here (review 09.11.2026, К23, С10)
  clientType: clientType().notNull().default("flower_shop"),
  notes: text().notNull().default(""),
  source: clientSource().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const seasons = pgTable("seasons", {
  id: id(),
  name: text().notNull(),
  ordersOpenFrom: date().notNull(),
  peakDate: date().notNull(),
  pickupFrom: date().notNull(),
  pickupTo: date().notNull(),
  status: seasonStatus().notNull().default("planning"),
  settings: jsonb().$type<SeasonSettings>().notNull(),
  orderSeq: integer().notNull().default(0), // unused since 12.12.2026: order numbers are eight random digits, 4829-1573 (services/orders.ts)
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const products = pgTable("products", {
  id: id(),
  line: productLine().notNull().default("tulpan"),
  name: text().notNull(),
  tulipType: tulipType(),
  color: text(),
  varieties: text(),
  unit: productUnit().notNull().default("stem"),
  packSize: integer().notNull().default(30),
  isActive: boolean().notNull().default(true),
  sortOrder: integer().notNull().default(0),
  // the variety's catalog number, «09 Strong Love» everywhere: the PDF, the site, orders, the warehouse's shelves (management 15.12.2026);
  // kept for good, a new variety takes the next free one
  number: integer().unique(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const priceRules = pgTable(
  "price_rules",
  {
    id: id(),
    seasonId: uuid()
      .notNull()
      .references(() => seasons.id, { onDelete: "cascade" }),
    dateFrom: date().notNull(),
    dateTo: date().notNull(),
    minStems: integer().notNull(), // from this many flowers in the order; one price for classic and double (27.11.2026)
    pricePerStem: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check("price_rules_dates", sql`${t.dateFrom} <= ${t.dateTo}`),
    check("price_rules_stems", sql`${t.minStems} > 0`),
    check("price_rules_price", sql`${t.pricePerStem} > 0`),
  ],
);

export const stockPlans = pgTable(
  "stock_plans",
  {
    seasonId: uuid()
      .notNull()
      .references(() => seasons.id, { onDelete: "cascade" }),
    productId: uuid()
      .notNull()
      .references(() => products.id),
    plannedStems: integer().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.seasonId, t.productId] })],
);

export const stockAdjustments = pgTable("stock_adjustments", {
  id: id(),
  seasonId: uuid()
    .notNull()
    .references(() => seasons.id, { onDelete: "cascade" }),
  productId: uuid()
    .notNull()
    .references(() => products.id),
  deltaStems: integer().notNull(),
  reason: text().notNull(),
  createdBy: uuid().references(() => users.id),
  createdAt: createdAt(),
});

export const orders = pgTable(
  "orders",
  {
    id: id(),
    number: text().notNull().unique(),
    publicToken: uuid().notNull().defaultRandom().unique(), // the client's order page on the site, /o/<token>
    seasonId: uuid()
      .notNull()
      .references(() => seasons.id),
    clientId: uuid()
      .notNull()
      .references(() => clients.id),
    status: orderStatus().notNull(),
    channel: orderChannel().notNull().default("whatsapp"),
    createdBy: orderCreatedBy().notNull(),
    prepaymentPct: integer().notNull(),
    subtotal: integer().notNull(),
    discountAmount: integer().notNull().default(0),
    total: integer().notNull(),
    discountReason: text(),
    priceLockedAt: timestamp({ withTimezone: true }),
    holdUntil: timestamp({ withTimezone: true }),
    pickupDate: date(),
    pickupTime: time(),
    pickupMethod: pickupMethod().notNull().default("self_pickup"),
    storageRequested: boolean().notNull().default(false),
    storageFee: integer().notNull().default(0), // part of total: storage_fee_per_day × days from the order day to pickup
    commentClient: text().notNull().default(""),
    commentInternal: text().notNull().default(""),
    commentWaybill: text().notNull().default(""), // printed on both copies of the waybill (Nikita 30.12.2026)
    // the manager's own price of one tulip, over the grid and the season's double price; null = theirs (Nikita 30.12.2026)
    agreedClassic: integer(),
    agreedDouble: integer(),
    confirmedAt: timestamp({ withTimezone: true }),
    // the client told the bot they are ready to pay the prepayment: «выставьте счёт» on the board until an invoice or a payment is recorded (10.12.2026)
    payReadyAt: timestamp({ withTimezone: true }),
    issuedAt: timestamp({ withTimezone: true }),
    cancelledAt: timestamp({ withTimezone: true }),
    cancelReason: text(),
    // corporate bouquets (Nikita 15.12.2026): how many and the agreed price of one; the lines are the varieties of one bouquet
    // (qty_packs = bouquets, pack_size = that variety's flowers in a bouquet), taken from the same stock. null = an order of packs
    bouquets: integer(),
    bouquetPrice: integer(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("orders_discount", sql`${t.discountAmount} >= 0 and ${t.total} >= 0`),
    check("orders_agreed", sql`${t.agreedClassic} > 0 and ${t.agreedDouble} > 0`), // a null passes
    check("orders_bouquets", sql`(${t.bouquets} is null and ${t.bouquetPrice} is null) or (${t.bouquets} >= 1 and ${t.bouquetPrice} >= 0)`),
  ],
);

export const orderItems = pgTable(
  "order_items",
  {
    id: id(),
    orderId: uuid()
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    productId: uuid()
      .notNull()
      .references(() => products.id),
    qtyPacks: integer().notNull(),
    packSize: integer().notNull(),
    qtyStems: integer().notNull(),
    unitPrice: integer().notNull(),
    priceRuleId: uuid().references(() => priceRules.id, { onDelete: "set null" }),
    lineTotal: integer().notNull(),
    substituteProductId: uuid().references(() => products.id),
    substitutionNote: text(),
    issuedStems: integer().notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [check("order_items_qty", sql`${t.qtyPacks} >= 1 and ${t.qtyStems} = ${t.qtyPacks} * ${t.packSize}`)],
);

export const payments = pgTable(
  "payments",
  {
    id: id(),
    // becomes nullable with projects (stage 6): exactly one of order_id / project_id
    orderId: uuid()
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    kind: paymentKind().notNull(),
    method: paymentMethod().notNull(),
    status: paymentStatus().notNull(),
    amount: integer().notNull(),
    invoiceRef: text(), // Kaspi invoice number, or the acquirer's id of an online payment (the callback carries it)
    paidAt: timestamp({ withTimezone: true }),
    recordedBy: uuid().references(() => users.id),
    note: text().notNull().default(""),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check("payments_amount", sql`${t.amount} > 0`)],
);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

// The receipt of a payment: a photo or a PDF the manager attaches (Алиям 17.12.2026). In the database, so the daily dump
// keeps it with the money it proves; a table of its own, so reading payments never drags the files along.
// shortcut: files in Postgres (≈0.2 MB a photo after the browser shrinks it), fine for a season of ~1000 orders; move to disk
// storage if the dumps outgrow the server's disk
export const paymentReceipts = pgTable("payment_receipts", {
  paymentId: uuid()
    .primaryKey()
    .references(() => payments.id, { onDelete: "cascade" }),
  name: text().notNull(),
  type: text().notNull(),
  data: bytea().notNull(),
  createdAt: createdAt(),
});

export const orderEvents = pgTable("order_events", {
  id: id(),
  orderId: uuid().references(() => orders.id, { onDelete: "cascade" }),
  type: eventType().notNull(),
  fromStatus: text(),
  toStatus: text(),
  payload: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  actorType: actorType().notNull(),
  actorId: uuid().references(() => users.id),
  createdAt: createdAt(),
});

export const conversations = pgTable(
  "conversations",
  {
    id: id(),
    clientId: uuid()
      .notNull()
      .references(() => clients.id),
    channel: messageChannel().notNull(),
    externalId: text().notNull(),
    providerChannelId: text(),
    lastMessageAt: timestamp({ withTimezone: true }),
    lastInboundAt: timestamp({ withTimezone: true }),
    unreadCount: integer().notNull().default(0),
    prefillToken: text().unique(), // site link with the client's contacts filled in (spec §14), valid 30 days from prefillTokenAt
    prefillTokenAt: timestamp({ withTimezone: true }),
    assistantMutedAt: timestamp({ withTimezone: true }), // the bot keeps quiet in this chat (spec §19)
    // the bot handed the chat over and no one from our side has written since: «Ждут менеджера» on «Сегодня» (14.12.2026)
    handoffAt: timestamp({ withTimezone: true }),
    handoffReason: text(),
    // the bot writes again then, once, if the client stays quiet: «подумаю», «отвечу послезавтра», a catalog link (Алиям 14.12.2026)
    followUpAt: timestamp({ withTimezone: true }),
    followUpNote: text(),
    // «Не актуально» on the board's «Новый» (Алиям 16.12.2026): the inquiry is off the board until the client writes again
    leadClosedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique().on(t.channel, t.externalId)],
);

export const messages = pgTable("messages", {
  id: id(),
  conversationId: uuid()
    .notNull()
    .references(() => conversations.id),
  direction: messageDirection().notNull(),
  author: messageAuthor().notNull(),
  text: text().notNull(),
  attachments: jsonb().$type<unknown[]>().notNull().default([]),
  externalMessageId: text().unique(),
  status: messageStatus().notNull(),
  error: text(),
  templateKey: text(),
  sentAt: timestamp({ withTimezone: true }),
  readAt: timestamp({ withTimezone: true }),
  isEcho: boolean().notNull().default(false),
  createdAt: createdAt(),
});

// One assistant run per client message (spec §19 «Журнал»): how the bot answered or why it kept quiet
export const assistantOutcome = pgEnum("assistant_outcome", ["sent", "draft", "silent", "error"]);
export type RunStep = Pick<ModelReply, "text" | "reasoning" | "usage"> & { ms: number; calls: { name: string; args: string; result: unknown; crash?: string }[] };

export const assistantRuns = pgTable("assistant_runs", {
  id: id(),
  conversationId: uuid()
    .notNull()
    .references(() => conversations.id),
  messageId: uuid()
    .notNull()
    .references(() => messages.id), // the client's message that started the run
  mode: text().notNull(),
  model: text().notNull(),
  effort: text().notNull(),
  rules: text().notNull(), // hash of the prompt: which restrictions.md + knowledge.md + season terms the bot followed
  outcome: assistantOutcome().notNull(),
  reason: text().notNull().default(""), // why it kept quiet, or the error
  steps: jsonb().$type<RunStep[]>().notNull().default([]),
  ms: integer().notNull(),
  createdAt: createdAt(),
});

// «Настройки → Журнал» (Nikita 13.12.2026): every CRM action, login, site request, server error and background failure,
// one line each, so whatever goes wrong can be traced; orders, chats and bot runs keep their own journals as before
export const journal = pgTable(
  "journal",
  {
    id: id(),
    source: text().notNull(), // crm | login | site | wazzup | timer | telegram | error
    actorId: uuid().references(() => users.id), // who in the CRM; empty for the site, Wazzup and the server
    action: text().notNull(), // what, in words: «Статус заказа», «Заказ с сайта»
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}), // with what: the form or request, secrets hidden
    ok: boolean().notNull(),
    result: text().notNull().default(""), // the answer shown, the error, or where it led
    ms: integer(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.createdAt)],
);

// Small facts kept between requests: the WhatsApp channel state and the last webhook time (stage E)
export const appState = pgTable("app_state", {
  key: text().primaryKey(),
  value: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
