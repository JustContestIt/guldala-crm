// Every change of an order's status or money goes through here: one transaction, one order_events row (spec §3.10)
import { randomInt } from "node:crypto";
import { and, asc, desc, eq, ilike, inArray, isNotNull, lt, or, sql, type SQLWrapper } from "drizzle-orm";
import { db, type Db } from "@/db";
import { clients, orderEvents, orderItems, orders, paymentReceipts, payments, products, users } from "@/db/schema";
import {
  agreedProblem,
  discounted,
  dueOnline,
  findRule,
  isValidPct,
  pctRule,
  negotiable,
  money,
  prepaymentAmount,
  orderProblems,
  prepayDiscountPct,
  priceLines,
  RESERVING,
  shortages,
  stemPrice,
  stemsOf,
  storageDays,
  type Agreed,
  type Status,
  type TulipType,
} from "@/lib/calc";
import { almatyDay, dm, normalizeEmail, normalizePhone, num, PHONE_ERROR, prettyPhone, tenge } from "@/lib/format";
import { holdEnd } from "@/lib/board";
import { balanceDue, doublePrice, hoursFor, negotiableFrom, whiteOver } from "@/lib/settings";
import { canMove, PAYABLE, STATUS_LABEL } from "@/lib/status";
import { paymentProvider, type PayResult } from "@/integrations/payments";
import type { OrderView } from "@/lib/templates";
import { available, currentSeason, getSeason, lockStock, seasonRules, tulips, type Season } from "./catalog";

export type Actor = { id: string; role: "owner" | "operator" };
export type Order = typeof orders.$inferSelect;
export type Channel = Order["channel"];
export type PayMethod = (typeof payments.$inferSelect)["method"];
export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };

// A business rule said no: rolls the transaction back and reaches the user as text
class Refusal extends Error {}
function fail(msg: string): never {
  throw new Refusal(msg);
}

async function run<T extends object>(fn: () => Promise<T | void>): Promise<Result<T>> {
  try {
    return { ok: true, ...((await fn()) as T) };
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, error: e.message };
    throw e;
  }
}

const HOUR = 3_600_000;

function log(
  tx: Db,
  orderId: string,
  actor: Actor | null,
  type: (typeof orderEvents.$inferInsert)["type"],
  extra: { fromStatus?: string | null; toStatus?: string; payload?: Record<string, unknown>; actorType?: "client" } = {},
) {
  const { actorType = actor ? "user" : "system", ...rest } = extra;
  return tx.insert(orderEvents).values({ orderId, type, actorType, actorId: actor?.id ?? null, ...rest });
}

async function setStatus(tx: Db, o: Order, to: Status, actor: Actor | null, set: Partial<Order> = {}, payload?: Record<string, unknown>) {
  if (!canMove(o.status, to)) fail(`Нельзя перевести заказ из «${STATUS_LABEL[o.status]}» в «${STATUS_LABEL[to]}»`);
  const [n] = await tx.update(orders).set({ ...set, status: to }).where(eq(orders.id, o.id)).returning();
  await log(tx, o.id, actor, "status_change", { fromStatus: o.status, toStatus: to, payload });
  return n;
}

// confirmed holds whose time ran out → expired, freeing the flowers. Lazy before each operation now, cron at stage 4.
// A booking with money on it stays (Nikita 30.12.2026): only the manager cancels it
export async function expireHolds(d: Db = db) {
  return d.transaction(async (tx) => {
    const rows = await tx
      .update(orders)
      .set({ status: "expired" })
      .where(and(eq(orders.status, "confirmed"), lt(orders.holdUntil, new Date()), sql`${paidSql} <= 0`))
      .returning({ id: orders.id });
    if (rows.length)
      await tx.insert(orderEvents).values(
        rows.map((r) => ({ orderId: r.id, type: "status_change" as const, fromStatus: "confirmed", toStatus: "expired", actorType: "system" as const })),
      );
    return rows.length;
  });
}

async function lockOrder(tx: Db, id: string) {
  const [o] = await tx.select().from(orders).where(eq(orders.id, id)).for("update");
  return o ?? fail("Заказ не найден");
}

const LABEL = (n: SQLWrapper, name: SQLWrapper) => sql<string>`case when ${n} is null then ${name} else lpad(${n}::text, 2, '0') || ' ' || ${name} end`;

const itemRows = (d: Db, orderId: string | string[]) =>
  d
    .select({
      id: orderItems.id,
      orderId: orderItems.orderId,
      productId: orderItems.productId,
      substituteProductId: orderItems.substituteProductId,
      substitutionNote: orderItems.substitutionNote,
      qtyPacks: orderItems.qtyPacks,
      packSize: orderItems.packSize,
      qtyStems: orderItems.qtyStems,
      unitPrice: orderItems.unitPrice,
      lineTotal: orderItems.lineTotal,
      issuedStems: orderItems.issuedStems,
      createdAt: orderItems.createdAt,
      // «09 Strong Love» (lib/format numbered): every card, message, letter, PDF and the warehouse read the number from here
      name: LABEL(products.number, products.name),
      tulipType: products.tulipType,
      color: products.color,
      substituteName: sql<string | null>`(select ${LABEL(sql`s.number`, sql`s.name`)} from products s where s.id = ${orderItems.substituteProductId})`,
    })
    .from(orderItems)
    .innerJoin(products, eq(products.id, orderItems.productId))
    .where(Array.isArray(orderId) ? inArray(orderItems.orderId, orderId) : eq(orderItems.orderId, orderId))
    .orderBy(asc(orderItems.createdAt), sql`${products.number} asc nulls last`, asc(products.sortOrder));

export type ItemRow = Awaited<ReturnType<typeof itemRows>>[number];

// by the time the money came, what is still awaited last: the card and the waybill list the parts in this order
const paysOf = (d: Db, orderId: string) => d.select().from(payments).where(eq(payments.orderId, orderId)).orderBy(asc(payments.paidAt), asc(payments.updatedAt));

type StockLine = { productId: string; name: string; qtyStems: number; packSize: number };

type LineLike = Pick<ItemRow, "productId" | "substituteProductId" | "name" | "substituteName" | "qtyStems" | "packSize">;

// Stock lines of the order as it stands: a substituted line takes the substitute's flowers
const stockLines = (items: LineLike[]): StockLine[] =>
  items.map((i) => ({
    productId: i.substituteProductId ?? i.productId,
    name: i.substituteName ?? i.name,
    qtyStems: i.qtyStems,
    packSize: i.packSize,
  }));

// Locks the season's stock and refuses if `lines` don't fit next to every other order
async function checkStock(tx: Db, o: Order, lines: StockLine[]) {
  await lockStock(tx, o.seasonId);
  // a bouquet line's «pack» is one bouquet's flowers of it: short of stock is told in pieces
  const short = shortages(o.bouquets === null ? lines : lines.map((l) => ({ ...l, packSize: 1 })), await available(o.seasonId, tx, o.id));
  if (short.length) fail(`Не хватает: ${short.join("; ")}`);
}

async function retotal(tx: Db, o: Order) {
  const [{ s }] = await tx
    .select({ s: sql<number>`coalesce(sum(${orderItems.lineTotal}), 0)::int` })
    .from(orderItems)
    .where(eq(orderItems.orderId, o.id));
  const discount = Math.min(o.discountAmount, s);
  const [n] = await tx
    .update(orders)
    .set({ subtotal: s, discountAmount: discount, total: s - discount + o.storageFee })
    .where(eq(orders.id, o.id))
    .returning();
  return n;
}

// The grid day a line is priced by: today until the price is locked (spec §9); after the lock the lock day,
// for whatever prepayment % is chosen (review 09.11.2026, К28); a line added after the lock keeps its own day
const priceDay = (o: Order, lineCreated: Date) => {
  if (!o.priceLockedAt) return almatyDay(new Date());
  const lock = almatyDay(o.priceLockedAt);
  const own = almatyDay(lineCreated);
  return own > lock ? own : lock;
};

const agreedOf = (o: Order): Agreed => ({ classic: o.agreedClassic, double: o.agreedDouble });

// Brings the lines to the grid of their price day and the band the whole order reaches, or to the order's agreed price; a prepaid
// order keeps what it was paid at, unless the manager has just changed the agreed price (`agreed`: from what to what, for the journal)
async function reprice(tx: Db, o: Order, actor: Actor | null, agreed?: { from: Agreed; to: Agreed }) {
  if (o.bouquets !== null || (!agreed && !["new", "confirmed", "expired"].includes(o.status))) return o; // bouquets: the price of a bouquet, no grid
  const rules = await seasonRules(o.seasonId, tx);
  const settings = (await getSeason(o.seasonId, tx))!.settings;
  let changed = false;
  const items = await itemRows(tx, o.id);
  const stems = stemsOf(items);
  for (const it of items) {
    const day = priceDay(o, it.createdAt);
    const rule = findRule(rules, day, stems);
    const own = agreedOf(o)[it.tulipType as TulipType];
    if (!rule && own === null) continue; // no price today: keep the last one
    const price = own ?? discounted(stemPrice(rule!, it.tulipType as TulipType, doublePrice(settings)), prepayDiscountPct(settings, o.prepaymentPct, day, o.pickupDate));
    if (price === it.unitPrice) continue;
    changed = true;
    await tx.update(orderItems).set({ unitPrice: price, priceRuleId: rule?.id ?? null, lineTotal: it.qtyStems * price }).where(eq(orderItems.id, it.id));
  }
  if (!changed && !agreed) return o;
  const n = await retotal(tx, o);
  await log(tx, o.id, actor, "edit", { payload: { ...(agreed ? { agreed } : { repriced: almatyDay(o.priceLockedAt ?? new Date()) }), totalFrom: o.total, totalTo: n.total } });
  return n;
}

// Payment reached the prepayment of a confirmed order → prepaid, price locked
async function syncPrepaid(tx: Db, o: Order, actor: Actor | null) {
  if (o.status !== "confirmed") return o;
  const m = money(o.total, o.prepaymentPct, await paysOf(tx, o.id));
  if (!m.prepaid) return o;
  return setStatus(tx, o, "prepaid", actor, { priceLockedAt: o.priceLockedAt ?? new Date() }, { paid: m.paid });
}

// Locks the order for the whole transaction; holds that ran out are expired first
function mutate<T extends object>(orderId: string, fn: (tx: Db, o: Order, season: Season) => Promise<T | void>) {
  return run<T>(async () => {
    await expireHolds();
    const { r, from, to } = await db.transaction(async (tx) => {
      const o = await lockOrder(tx, orderId);
      const r = await fn(tx, o, (await getSeason(o.seasonId, tx))!);
      const [{ status }] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId));
      return { r, from: o.status, to: status };
    });
    await notify(orderId, from, to);
    return r;
  });
}

// К23: the confirmation letter (and, for a step on an existing order, the WhatsApp message) once the order becomes
// «Бронь» or «Предоплачен», after the commit. Imported on use: that module reads the order back through this one.
const notify = async (orderId: string, from: Status | null, to: Status) => (await import("./confirmations")).notifyOnStatus(orderId, from, to);

const holdFrom = (now: Date, s: Season) => new Date(now.getTime() + s.settings.hold_days * 24 * HOUR);
const NO_PREPAY_BY_HAND = "Без предоплаты заказ оформляет только менеджер";
const lockOnConfirm = (s: Season, now: Date) => (s.settings.price_lock_on === "confirmed" ? now : null);
const line = (p: typeof products.$inferSelect) => ({ productId: p.id, tulipType: p.tulipType as TulipType, name: p.name, color: p.color });

export type NewOrder = {
  phone: string;
  name: string;
  company: string;
  lines: { productId: string; qtyPacks: number }[];
  pct: number;
  pickupDate: string | null;
  pickupTime: string | null;
  pickupMethod: "self_pickup" | "delivery";
  storage: boolean;
  commentClient: string;
  commentInternal: string;
  channel: Channel;
  createdBy?: "client" | "operator"; // client = the site form (spec §14): over-stock is refused, not saved as `new`
  prefillToken?: string | null;
  email?: string;
  clientType?: (typeof clients.$inferInsert)["clientType"]; // «Вручную» sets it (call 14.12.2026); the site and the bot leave the client's as is, a new one is «Новый»
  // Skips «Новый» (review 09.11.2026, К28): hold = «Бронь» for hold_days; invoice = «Бронь» awaiting a Kaspi invoice
  // for the prepayment; paid = the cash prepayment is taken → «Предоплачен» (an operator only)
  start?: "hold" | "invoice" | "paid";
  // corporate bouquets (Nikita 15.12.2026), the manager only: how many, the agreed price of one, and one bouquet's varieties;
  // `lines` is then empty. Flowers come off the same stock, no grid, no minimum
  bouquet?: { count: number; price: number; lines: { productId: string; stems: number }[] };
  agreed?: Agreed; // the manager's own price of a tulip (Nikita 30.12.2026)
};

// Spec §5.3: price by today's grid; `new` (the operator confirms) unless `start` books it at once; short of stock is refused for the site and for a booking
export function createOrder(input: NewOrder, actor: Actor | null) {
  return run<{ id: string; number: string; status: Status; shortages: string[] }>(async () => {
    const phone = normalizePhone(input.phone) ?? fail(PHONE_ERROR);
    const email = normalizeEmail(input.email ?? "");
    if (email === undefined) fail("Почта: проверьте адрес, например name@mail.kz");
    if (input.start === "paid" && !actor) fail("Наличные принимает оператор");
    if (input.pct === 0 && !actor) fail(NO_PREPAY_BY_HAND);
    const season = await currentSeason();
    if (!season || season.status !== "open") fail("Нет открытого сезона — откройте его в настройках");
    const s = season.settings;
    const all = await tulips();
    const b = input.bouquet;
    if (b) {
      if (!actor) fail("Букеты оформляет менеджер");
      if (!(Number.isInteger(b.count) && b.count >= 1)) fail("Букетов — целое число, от 1");
      if (!(Number.isInteger(b.price) && b.price >= 1)) fail("Цена букета — целое число тенге больше нуля");
      if (b.lines.some((l) => !(Number.isInteger(l.stems) && l.stems >= 1))) fail("Тюльпанов сорта в букете — целое число, от 1");
      if (new Set(b.lines.map((l) => l.productId)).size < b.lines.length) fail("Сорт в букете дважды: сложите его в одну строку");
    }
    const agreed = (!b && input.agreed) || { classic: null, double: null };
    if (!actor && (agreed.classic ?? agreed.double) !== null) fail("Договорную цену ставит менеджер");
    const badPrice = agreedProblem(agreed);
    if (badPrice) fail(badPrice);
    const product = (id: string) => all.find((x) => x.id === id && x.isActive) ?? fail("Цвет не найден или выключен");
    const lines = b
      ? b.lines.map((l) => ({ ...line(product(l.productId)), qtyPacks: b.count, packSize: l.stems }))
      : input.lines.map((l) => ({ ...line(product(l.productId)), qtyPacks: l.qtyPacks, packSize: product(l.productId).packSize }));
    const problems = orderProblems({
      lines,
      settings: b ? { ...s, min_order_stems: 0 } : s, // a bouquet order has no minimum
      pct: input.pct,
      manager: !!actor,
      pickupDate: input.pickupDate,
      pickupTime: input.pickupTime,
      pickupFrom: season.pickupFrom,
      pickupTo: season.pickupTo,
    });
    if (problems.length) fail(problems.join(". "));
    const day = almatyDay(new Date());
    // a bigger order is priced by hand: only Tatiana takes it (Tatiana 27.11.2026)
    if (input.createdBy === "client" && negotiable(s, stemsOf(lines)))
      fail(`От ${num(negotiableFrom(s))} шт цена договорная — напишите нам в WhatsApp`);
    // white must not go to one buyer (Алиям 08.12.2026), at most 10 % of an order (call 14.12.2026): the site and the bot are refused, the manager may book more herself
    const white = whiteOver(lines, s);
    if (input.createdBy === "client" && white) fail(white);
    // bouquets: the agreed price of the order; the lines only carry the flowers
    const priced = b
      ? { lines: lines.map((l) => ({ ...l, qtyStems: l.qtyPacks * l.packSize, unitPrice: 0, priceRuleId: null, lineTotal: 0 })), subtotal: b.count * b.price, missing: false }
      : priceLines(lines, await seasonRules(season.id), day, {
          offPct: prepayDiscountPct(s, input.pct, day, input.pickupDate),
          doublePrice: doublePrice(s),
          agreed,
        });
    if (priced.missing) fail(`Нет цены на ${dm(day)} — проверьте сетку цен`);
    const storageFee = input.storage && !b ? storageDays(day, input.pickupDate) * s.storage_fee_per_day : 0;

    await expireHolds();
    const created = await db.transaction(async (tx) => {
      await lockStock(tx, season.id);
      const short = shortages(
        priced.lines.map((l, i) => ({ productId: l.productId!, name: lines[i].name, qtyStems: l.qtyStems, packSize: b ? 1 : l.packSize })),
        await available(season.id, tx),
      );
      const byClient = input.createdBy === "client";
      if (short.length && (byClient || input.start)) fail(`Не хватает: ${short.join("; ")}`);
      // an order without `start` lands in «Новый» and is confirmed by hand (Nikita 09.11.2026, instead of the 100 000 ₸ threshold); no stock is held until then
      const status: Status = input.start ? "confirmed" : "new";
      const now = new Date();

      const [client] = await tx
        .insert(clients)
        .values({ phone, name: input.name, company: input.company || null, email, source: "order", clientType: input.clientType ?? "new" })
        .onConflictDoUpdate({
          target: clients.phone,
          set: {
            name: sql`coalesce(nullif(excluded.name, ''), ${clients.name})`,
            company: sql`coalesce(excluded.company, ${clients.company})`,
            email: sql`coalesce(excluded.email, ${clients.email})`,
            ...(input.clientType && { clientType: input.clientType }),
          },
        })
        .returning({ id: clients.id });
      // eight random digits shown as 4829-1573, easier to read out: neither the year nor how many orders there are (Nikita 12.12.2026); lockStock above
      // serializes order creation, so a number checked free here is still free at the insert
      let number: string;
      do number = String(randomInt(10_000_000, 100_000_000)).replace(/^\d{4}/, "$&-");
      while ((await tx.select({ id: orders.id }).from(orders).where(eq(orders.number, number)).limit(1)).length);

      const [o] = await tx
        .insert(orders)
        .values({
          number,
          seasonId: season.id,
          clientId: client.id,
          status,
          channel: input.channel,
          createdBy: input.createdBy ?? "operator",
          prepaymentPct: input.pct,
          subtotal: priced.subtotal,
          storageFee,
          total: priced.subtotal + storageFee,
          pickupDate: input.pickupDate,
          pickupTime: input.pickupTime,
          pickupMethod: input.pickupMethod,
          storageRequested: input.storage && !b,
          bouquets: b?.count ?? null,
          bouquetPrice: b?.price ?? null,
          commentClient: input.commentClient,
          commentInternal: input.commentInternal,
          agreedClassic: agreed.classic,
          agreedDouble: agreed.double,
          ...(input.start && { confirmedAt: now, holdUntil: holdFrom(now, season), priceLockedAt: lockOnConfirm(season, now) }),
        })
        .returning();
      await tx.insert(orderItems).values(
        priced.lines.map((l) => ({
          orderId: o.id,
          productId: l.productId!,
          qtyPacks: l.qtyPacks,
          packSize: l.packSize,
          qtyStems: l.qtyStems,
          unitPrice: l.unitPrice,
          priceRuleId: l.priceRuleId,
          lineTotal: l.lineTotal,
        })),
      );
      await log(tx, o.id, actor, "status_change", {
        toStatus: status,
        ...(byClient && { actorType: "client" }),
        payload: {
          created: true,
          ...(short.length && { shortages: short }),
          ...(input.prefillToken && { prefill: input.prefillToken }),
        },
      });
      // a booking without prepayment has nothing to wait for: straight to «Предоплачен», no hold to expire
      if (input.start === "hold" && input.pct === 0) return { id: o.id, number, status: (await syncPrepaid(tx, o, actor)).status, shortages: short };
      if (input.start !== "invoice" && input.start !== "paid") return { id: o.id, number, status, shortages: short };
      const paid = input.start === "paid";
      const [pay] = await tx
        .insert(payments)
        .values({
          orderId: o.id,
          kind: "prepayment",
          method: paid ? "cash" : "kaspi_invoice",
          status: paid ? "paid" : "pending",
          amount: money(o.total, o.prepaymentPct, []).prepayment,
          paidAt: paid ? now : null,
          recordedBy: actor?.id ?? null,
          note: "",
        })
        .returning();
      await log(tx, o.id, actor, "payment", { payload: { paymentId: pay.id, amount: pay.amount, method: pay.method, status: pay.status } });
      const n = await syncPrepaid(tx, o, actor);
      return { id: o.id, number, status: n.status, shortages: short };
    });
    await notify(created.id, null, created.status);
    return created;
  });
}

export const confirmOrder = (orderId: string, actor: Actor) =>
  mutate(orderId, async (tx, o, season) => {
    if (o.status !== "new") fail("Подтвердить можно только новый заказ");
    await checkStock(tx, o, stockLines(await itemRows(tx, o.id)));
    o = await reprice(tx, o, actor);
    const now = new Date();
    o = await setStatus(tx, o, "confirmed", actor, { confirmedAt: now, holdUntil: holdFrom(now, season), priceLockedAt: lockOnConfirm(season, now) });
    await syncPrepaid(tx, o, actor); // «без предоплаты»: nothing to wait for
  });

// Expired hold back to confirmed: stock again, today's price, a new hold (spec §7)
export const resumeOrder = (orderId: string, actor: Actor) =>
  mutate(orderId, async (tx, o, season) => {
    if (o.status !== "expired") fail("Возобновить можно только истёкшую бронь");
    await checkStock(tx, o, stockLines(await itemRows(tx, o.id)));
    o = await reprice(tx, { ...o, priceLockedAt: null }, actor); // a lock taken at confirm doesn't survive expiry
    const now = new Date();
    o = await setStatus(tx, o, "confirmed", actor, { confirmedAt: now, holdUntil: holdFrom(now, season), priceLockedAt: lockOnConfirm(season, now) });
    await syncPrepaid(tx, o, actor);
  });

export const extendHold = (orderId: string, until: Date, actor: Actor) =>
  mutate(orderId, async (tx, o) => {
    if (o.status !== "confirmed") fail("Продлить можно только бронь");
    if (!(until.getTime() > Date.now())) fail("Новый срок брони — в будущем");
    await tx.update(orders).set({ holdUntil: until }).where(eq(orders.id, o.id));
    await log(tx, o.id, actor, "edit", { payload: { holdUntil: { from: o.holdUntil, to: until } } });
  });

// Another prepayment % before the prepayment: the price follows the grid of the price day for the new % (review 09.11.2026, К28)
export const setPrepaymentPct = (orderId: string, pct: number, actor: Actor | null) =>
  mutate(orderId, async (tx, o, season) => {
    if (!["new", "confirmed"].includes(o.status)) fail("Процент предоплаты меняется только до предоплаты");
    if (pct === 0 && !actor) fail(NO_PREPAY_BY_HAND);
    if (!isValidPct(pct, season.settings, !!actor)) fail(pctRule(season.settings, !!actor));
    if (pct === o.prepaymentPct) return;
    if ((await paysOf(tx, o.id)).some((p) => p.status === "pending")) fail("Сначала отмените ожидаемую оплату: она на прежнюю сумму");
    const [n] = await tx.update(orders).set({ prepaymentPct: pct }).where(eq(orders.id, o.id)).returning();
    await log(tx, o.id, actor, "edit", { payload: { pct: { from: o.prepaymentPct, to: pct } } });
    await syncPrepaid(tx, await reprice(tx, n, actor), actor);
  });

export const cancelOrder = (orderId: string, reason: string, actor: Actor) =>
  mutate(orderId, async (tx, o) => {
    if (!reason.trim()) fail("Укажите причину отмены");
    await setStatus(tx, o, "cancelled", actor, { cancelledAt: new Date(), cancelReason: reason.trim() }, { reason: reason.trim() });
  });

// «На выдаче» = the client got the waybill and goes to the warehouse: only a fully paid order (Алиям 17.12.2026, the balance
// is paid before the waybill, not at the gate)
export const markReady = (orderId: string, actor: Actor) =>
  mutate(orderId, async (tx, o, season) => {
    if (!season.settings.ready_status_enabled) fail("Колонка «На выдаче» выключена в настройках сезона");
    if (o.status !== "prepaid") fail(`Заказ в статусе «${STATUS_LABEL[o.status]}» не перевести в «На выдаче»`);
    o = await reprice(tx, o, actor);
    const m = money(o.total, o.prepaymentPct, await paysOf(tx, o.id));
    if (m.balance > 0) fail(`Сначала отметьте оплату остатка ${tenge(m.balance)}: в «На выдаче» — только полностью оплаченный заказ`);
    await setStatus(tx, o, "ready", actor);
  });

// A receipt (чек) of a payment: a photo or a PDF (Алиям 17.12.2026). Served back inline, so only types a browser shows safely
export type Receipt = { name: string; type: string; data: Buffer };
export const RECEIPT_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "application/pdf"];
export const RECEIPT_MAX = 4 * 1024 * 1024;
function checkReceipt(r: Receipt) {
  if (!RECEIPT_TYPES.includes(r.type)) fail("Чек — фото (JPG, PNG, HEIC) или PDF");
  if (!r.data.length || r.data.length > RECEIPT_MAX) fail("Чек больше 4 МБ: сфотографируйте ещё раз или пришлите PDF");
}
const saveReceipt = (tx: Db, paymentId: string, r: Receipt) =>
  tx
    .insert(paymentReceipts)
    .values({ paymentId, name: r.name.slice(0, 200) || "чек", type: r.type, data: r.data })
    .onConflictDoUpdate({ target: paymentReceipts.paymentId, set: { name: r.name.slice(0, 200) || "чек", type: r.type, data: r.data, createdAt: new Date() } });

// When the money came, as the manager says (the payment window, Алиям 17.12.2026): not ahead of now, not a year back
function paidWhen(at: Date | undefined, now: Date) {
  if (!at) return now;
  if (Number.isNaN(at.getTime()) || at.getTime() > now.getTime() + 5 * 60_000) fail("Время оплаты ещё не наступило");
  if (at.getTime() < now.getTime() - 365 * 86_400_000) fail("Дата оплаты — не раньше чем год назад");
  return at;
}

// `invoiceId`: the awaited Kaspi invoice the payment window was opened for
export type PaymentInput = { amount: number; method: PayMethod; paid: boolean; invoiceRef: string; note: string; paidAt?: Date; receipt?: Receipt | null; invoiceId?: string };

// Spec §5.3 «Отметить оплату»: a paid payment, or a Kaspi invoice issued and awaited (pending).
// «Счёт выставлен» for a booking's prepayment is told to the client in WhatsApp right away (10.12.2026); a payment that
// moves the order to «Предоплачен» is told by the status hook.
// Money that comes while a Kaspi invoice is awaited is paid against it: a part leaves the rest awaited, the last part closes it with
// its own sum. Order 8642-1917 (30.12.2026): two parts came, the invoice stayed open and got marked paid on top of them
export async function recordPayment(orderId: string, p: PaymentInput, actor: Actor) {
  const r = await mutate(orderId, async (tx, o) => {
    const inv = p.paid ? (await paysOf(tx, o.id)).find((x) => x.status === "pending" && x.method !== "online") : undefined;
    if (p.invoiceId && p.invoiceId !== inv?.id) fail("Счёт уже закрыт — обновите страницу");
    // an awaited invoice's money is a fact: taken for a lapsed hold too
    if (!PAYABLE.includes(o.status) && !(inv && o.status === "expired")) fail(`Заказ в статусе «${STATUS_LABEL[o.status]}» — оплату не принять`);
    if (!Number.isInteger(p.amount) || p.amount <= 0) fail("Сумма — целое число тенге больше нуля");
    o = await reprice(tx, o, actor);
    const m = money(o.total, o.prepaymentPct, await paysOf(tx, o.id));
    if (p.amount > m.balance) fail(`Сумма больше остатка к оплате (${tenge(m.balance)})`);
    const now = new Date();
    const at = p.paid ? paidWhen(p.paidAt, now) : null;
    if (p.receipt) checkReceipt(p.receipt);
    const closes = !!inv && p.amount >= inv.amount;
    const row = {
      orderId: o.id,
      kind: inv?.kind ?? (o.status === "confirmed" ? ("prepayment" as const) : ("balance" as const)),
      method: p.method,
      status: p.paid ? ("paid" as const) : ("pending" as const),
      amount: p.amount,
      invoiceRef: p.invoiceRef || (closes && inv.invoiceRef) || null,
      paidAt: at,
      recordedBy: actor.id,
      note: p.note,
    };
    if (inv && !closes) await tx.update(payments).set({ amount: inv.amount - p.amount }).where(eq(payments.id, inv.id));
    const [pay] = closes ? await tx.update(payments).set(row).where(eq(payments.id, inv.id)).returning() : await tx.insert(payments).values(row).returning();
    if (p.receipt) await saveReceipt(tx, pay.id, p.receipt);
    await log(tx, o.id, actor, "payment", {
      payload: { paymentId: pay.id, amount: pay.amount, method: pay.method, status: pay.status, invoiceRef: pay.invoiceRef, paidAt: at, receipt: !!p.receipt },
    });
    await tx.update(orders).set({ payReadyAt: null }).where(eq(orders.id, o.id)); // «клиент готов оплатить» is answered
    if (p.paid) await syncPrepaid(tx, o, actor);
    return { invoiced: !p.paid && p.method === "kaspi_invoice" && o.status === "confirmed" };
  });
  if (r.ok && r.invoiced) await (await import("./confirmations")).tellLater(orderId);
  return r;
}

// The client told the bot they are ready to pay the prepayment (10.12.2026): a mark for the manager on the board.
// `invoice` — a Kaspi invoice is already out, nothing to mark
export const markPayReady = (orderId: string) =>
  mutate(orderId, async (tx, o) => {
    if (o.status !== "new" && o.status !== "confirmed") fail("По этому заказу предоплата уже не ждётся");
    o = await reprice(tx, o, null);
    const pays = await paysOf(tx, o.id);
    const invoice = pays.filter((p) => p.status === "pending").reduce((a, p) => a + p.amount, 0);
    if (!invoice) {
      await tx.update(orders).set({ payReadyAt: new Date() }).where(eq(orders.id, o.id));
      await log(tx, o.id, null, "note", { actorType: "client", payload: { payReady: true } });
    }
    return { status: o.status, due: money(o.total, o.prepaymentPct, pays).prepaymentDue, invoice };
  });

export async function orderOfPayment(paymentId: string) {
  const [p] = await db.select({ orderId: payments.orderId }).from(payments).where(eq(payments.id, paymentId));
  return p?.orderId;
}

// The status now: the toast after a payment says whether the card moved (review 09.11.2026, К22)
export async function orderStatus(orderId: string) {
  const [o] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId));
  return o?.status;
}

// An awaited payment is in: Tatiana's «Оплачено» and the acquirer's callback both end here. The order is locked by the caller.
async function settle(tx: Db, o: Order, p: typeof payments.$inferSelect, actor: Actor | null, at = new Date()) {
  await tx.update(payments).set({ status: "paid", paidAt: at }).where(eq(payments.id, p.id));
  await log(tx, o.id, actor, "payment", { payload: { paymentId: p.id, amount: p.amount, method: p.method, status: "paid", invoiceRef: p.invoiceRef, paidAt: at } });
  await syncPrepaid(tx, await reprice(tx, o, actor), actor);
}

// The awaited Kaspi invoice (or online payment) got paid. Money is a fact, so it's accepted in any status but cancelled.
// `paidAt` and `receipt` come from the payment window (Алиям 17.12.2026)
export async function markInvoicePaid(paymentId: string, actor: Actor, extra: { paidAt?: Date; receipt?: Receipt | null } = {}) {
  const orderId = await orderOfPayment(paymentId);
  if (!orderId) return { ok: false as const, error: "Счёт не найден" };
  return mutate(orderId, async (tx, o) => {
    if (o.status === "cancelled") fail("Заказ отменён");
    const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId));
    if (p?.status !== "pending") fail("Счёт уже закрыт");
    const at = paidWhen(extra.paidAt, new Date());
    if (extra.receipt) {
      checkReceipt(extra.receipt);
      await saveReceipt(tx, p.id, extra.receipt);
    }
    await settle(tx, o, p, actor, at);
  });
}

// «Чек» added to a payment already recorded, or replaced (the receipt often comes after the money)
export async function attachReceipt(paymentId: string, receipt: Receipt, actor: Actor) {
  const orderId = await orderOfPayment(paymentId);
  if (!orderId) return { ok: false as const, error: "Платёж не найден" };
  return mutate(orderId, async (tx, o) => {
    const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId));
    if (p?.status !== "paid") fail("Чек прикрепляется к полученной оплате");
    checkReceipt(receipt);
    await saveReceipt(tx, p.id, receipt);
    await log(tx, o.id, actor, "edit", { payload: { receipt: { paymentId: p.id, amount: p.amount, name: receipt.name } } });
  });
}

export async function receiptFile(paymentId: string) {
  const [r] = await db
    .select({ name: paymentReceipts.name, type: paymentReceipts.type, data: paymentReceipts.data, orderId: payments.orderId })
    .from(paymentReceipts)
    .innerJoin(payments, eq(payments.id, paymentReceipts.paymentId))
    .where(eq(paymentReceipts.paymentId, paymentId));
  return r ?? null;
}

// The client went to pay online (services/public.ts payOrder) with the link `ref` for `amount`: the payment awaits the callback.
// An earlier unpaid link of the order is void, the client pays the newest one; a late payment of the old one still counts (settleOnline).
export const openOnlinePayment = (orderId: string, ref: string, amount: number) =>
  mutate(orderId, async (tx, o) => {
    o = await reprice(tx, o, null);
    const pays = await paysOf(tx, o.id);
    if (pays.some((p) => p.status === "pending" && p.method !== "online")) fail("Счёт Kaspi уже выставлен — оплатите его в приложении Kaspi");
    if (dueOnline(o.status, money(o.total, o.prepaymentPct, pays)) !== amount) fail("Сумма к оплате изменилась — обновите страницу");
    await tx.update(payments).set({ status: "cancelled" }).where(and(eq(payments.orderId, o.id), eq(payments.method, "online"), eq(payments.status, "pending")));
    const kind = o.status === "confirmed" ? "prepayment" : "balance";
    const [pay] = await tx.insert(payments).values({ orderId: o.id, kind, method: "online", status: "pending", amount, invoiceRef: ref, note: "" }).returning();
    await log(tx, o.id, null, "payment", { actorType: "client", payload: { paymentId: pay.id, amount, method: "online", status: "pending", invoiceRef: ref } });
  });

// The acquirer's callback (app/webhooks/payments): a repeat changes nothing; another amount stays unpaid with an alert in the journal.
// Accepted for a voided link and a cancelled order too: the money is in, Tatiana sorts it out.
export async function settleOnline(r: PayResult) {
  if (!r.paid) return { ok: true as const }; // declined: the link stays awaited, the client may try again
  const [found] = await db.select({ id: payments.id, orderId: payments.orderId }).from(payments).where(and(eq(payments.method, "online"), eq(payments.invoiceRef, r.ref)));
  if (!found) return { ok: false as const, error: `платёж ${r.ref} не найден` };
  return mutate(found.orderId, async (tx, o) => {
    const [p] = await tx.select().from(payments).where(eq(payments.id, found.id));
    if (p.status === "paid") return;
    if (p.amount !== r.amount) {
      const alert = `Оплата онлайн ${tenge(r.amount)} вместо ${tenge(p.amount)} (${r.ref}) — проверьте в кабинете банка`;
      console.error(`[payments] ${o.number}: ${alert}`); // Tatiana's push: the server log until the Telegram bot (stage H)
      await log(tx, o.id, null, "notification", { payload: { paymentId: p.id, alert } });
      return;
    }
    await settle(tx, o, p, null);
  });
}

export async function cancelInvoice(paymentId: string, actor: Actor) {
  const orderId = await orderOfPayment(paymentId);
  if (!orderId) return { ok: false as const, error: "Счёт не найден" };
  return mutate(orderId, async (tx, o) => {
    const [p] = await tx
      .update(payments)
      .set({ status: "cancelled" })
      .where(and(eq(payments.id, paymentId), eq(payments.status, "pending")))
      .returning();
    if (!p) fail("Счёт уже закрыт");
    await log(tx, o.id, actor, "payment", { payload: { paymentId, amount: p.amount, status: "cancelled" } });
  });
}

// Spec §5.5 «Выдача». Nothing is handed out while the order owes (Nikita 17.12.2026): the balance goes through the payment
// window first. Full: issued. Partial: `packs` per order line handed out now; the order keeps its status and its whole reserve.
export const issueOrder = (orderId: string, actor: Actor, packs?: Record<string, number>) =>
  mutate(orderId, async (tx, o, season) => {
    if (o.status === "confirmed" && !season.settings.issue_on_full_payment_allowed) fail("Выдача без предоплаты выключена в настройках сезона");
    if (!["confirmed", "prepaid", "ready"].includes(o.status)) fail(`Заказ в статусе «${STATUS_LABEL[o.status]}» не выдать`);
    o = await reprice(tx, o, actor);
    const { balance } = money(o.total, o.prepaymentPct, await paysOf(tx, o.id));
    if (balance > 0) fail(`Сначала отметьте оплату остатка ${tenge(balance)}: с долгом заказ не выдаётся`);
    if (packs) {
      const now = (await itemRows(tx, o.id)).map((i) => {
        const n = packs[i.id] ?? 0;
        const rest = (i.qtyStems - i.issuedStems) / i.packSize;
        if (!Number.isInteger(n) || n < 0 || n > rest) fail(`${i.substituteName ?? i.name}: можно выдать от 0 до ${rest} пач.`);
        return { i, n };
      });
      if (!now.some((x) => x.n)) fail("Укажите, сколько пачек выдали");
      // whatever is left is handed out now: that is a full issue
      if (now.some(({ i, n }) => i.issuedStems + n * i.packSize < i.qtyStems)) {
        if (o.status === "confirmed") fail("Без предоплаты заказ выдаётся только целиком, с полной оплатой");
        for (const { i, n } of now.filter((x) => x.n)) await tx.update(orderItems).set({ issuedStems: i.issuedStems + n * i.packSize }).where(eq(orderItems.id, i.id));
        await log(tx, o.id, actor, "edit", { payload: { issued: now.filter((x) => x.n).map(({ i, n }) => `${i.substituteName ?? i.name} ${n} пач.`).join(", ") } });
        return;
      }
    }
    await tx.update(orderItems).set({ issuedStems: sql`${orderItems.qtyStems}` }).where(eq(orderItems.orderId, o.id));
    await setStatus(tx, o, "issued", actor, { issuedAt: new Date() });
  });

const EDITABLE: Status[] = ["new", "confirmed", "prepaid", "ready"];

export const setDiscount = (orderId: string, amount: number, reason: string, actor: Actor) =>
  mutate(orderId, async (tx, o) => {
    if (actor.role !== "owner") fail("Скидку даёт только владелец");
    if (["issued", "cancelled"].includes(o.status)) fail("Заказ закрыт");
    if (!Number.isInteger(amount) || amount < 0 || amount > o.subtotal) fail(`Скидка — от 0 до ${tenge(o.subtotal)}`);
    if (amount > 0 && !reason.trim()) fail("Укажите причину скидки");
    const [n] = await tx
      .update(orders)
      .set({ discountAmount: amount, discountReason: amount ? reason.trim() : null, total: o.subtotal - amount + o.storageFee })
      .where(eq(orders.id, o.id))
      .returning();
    await log(tx, o.id, actor, "edit", { payload: { discount: { from: o.discountAmount, to: amount }, reason: reason.trim() } });
    await syncPrepaid(tx, n, actor);
  });

// «Цена за тюльпан» in the order card (Nikita 30.12.2026): one agreed price for a client's 40 000 split into three waybills, each
// an order of its own that the grid would price by its own size. null = back to the grid. Any manager, before the order is closed
export const setAgreedPrice = (orderId: string, to: Agreed, actor: Actor) =>
  mutate(orderId, async (tx, o) => {
    if (o.bouquets !== null) fail("У букетов своя договорная цена — за букет");
    if (["issued", "cancelled"].includes(o.status)) fail("Заказ закрыт");
    const bad = agreedProblem(to);
    if (bad) fail(bad);
    const from = agreedOf(o);
    if (from.classic === to.classic && from.double === to.double) fail("Цена не изменилась");
    if ((await paysOf(tx, o.id)).some((p) => p.status === "pending")) fail("Сначала отмените ожидаемую оплату: она на прежнюю сумму");
    const [n] = await tx.update(orders).set({ agreedClassic: to.classic, agreedDouble: to.double }).where(eq(orders.id, o.id)).returning();
    await syncPrepaid(tx, await reprice(tx, n, actor, { from, to }), actor);
  });

export type ItemsEdit = { existing: { itemId: string; qtyPacks: number }[]; added: { productId: string; qtyPacks: number }[] };

// «Изменить состав». After the price is locked, extra packs go as a new line at today's grid price (spec §9).
export const editItems = (orderId: string, edit: ItemsEdit, actor: Actor) =>
  mutate(orderId, async (tx, o, season) => {
    if (actor.role !== "owner") fail("Состав меняет только владелец");
    if (o.bouquets !== null) fail("Состав букетов здесь не меняется: отмените заказ и оформите заново во «Вручную»");
    if (!EDITABLE.includes(o.status)) fail(`Заказ в статусе «${STATUS_LABEL[o.status]}» не изменить`);
    const items = await itemRows(tx, o.id);
    const all = await tulips(tx);
    const locked = !!o.priceLockedAt;
    const added = edit.added.filter((a) => a.qtyPacks > 0);
    const changed: { item: ItemRow; qtyPacks: number }[] = [];
    for (const e of edit.existing) {
      const item = items.find((i) => i.id === e.itemId) ?? fail("Строка заказа не найдена");
      if (!Number.isInteger(e.qtyPacks) || e.qtyPacks < 0) fail("Количество — целое число пачек");
      if (e.qtyPacks === item.qtyPacks) continue;
      if (locked && e.qtyPacks > item.qtyPacks) added.push({ productId: item.productId, qtyPacks: e.qtyPacks - item.qtyPacks });
      else changed.push({ item, qtyPacks: e.qtyPacks });
    }
    if (!changed.length && !added.length) fail("Состав не изменился");

    const newLines = added.map((a) => {
      const p = all.find((x) => x.id === a.productId && x.isActive) ?? fail("Цвет не найден или выключен");
      return { productId: p.id, tulipType: p.tulipType as TulipType, qtyPacks: a.qtyPacks, packSize: p.packSize, name: p.name };
    });
    const after = [
      ...items
        .map((i) => ({ i, qtyPacks: changed.find((c) => c.item.id === i.id)?.qtyPacks ?? i.qtyPacks }))
        .filter((x) => x.qtyPacks > 0)
        .map(({ i, qtyPacks }) => ({ ...i, qtyPacks, qtyStems: qtyPacks * i.packSize, tulipType: i.tulipType as TulipType })),
      ...newLines.map((l) => ({ ...l, qtyStems: l.qtyPacks * l.packSize, substituteProductId: null, substituteName: null })),
    ];
    const problems = orderProblems({
      lines: after,
      settings: season.settings,
      pct: o.prepaymentPct,
      manager: true, // the % doesn't change here: whatever was accepted stands
      pickupDate: null, // pickup fields don't change here
      pickupTime: null,
      pickupFrom: season.pickupFrom,
      pickupTo: season.pickupTo,
    });
    if (problems.length) fail(problems.join(". "));
    if (RESERVING.includes(o.status)) await checkStock(tx, o, stockLines(after));

    const today = almatyDay(new Date());
    const off = prepayDiscountPct(season.settings, o.prepaymentPct, today, o.pickupDate);
    const priced = priceLines(newLines, await seasonRules(o.seasonId, tx), today, { offPct: off, orderStems: stemsOf(after), doublePrice: doublePrice(season.settings), agreed: agreedOf(o) });
    if (priced.missing) fail("Нет цены на сегодня для добавленных строк — проверьте сетку цен");
    for (const { item, qtyPacks } of changed) {
      if (qtyPacks === 0) await tx.delete(orderItems).where(eq(orderItems.id, item.id));
      else
        await tx
          .update(orderItems)
          .set({ qtyPacks, qtyStems: qtyPacks * item.packSize, lineTotal: qtyPacks * item.packSize * item.unitPrice })
          .where(eq(orderItems.id, item.id));
    }
    if (priced.lines.length)
      await tx.insert(orderItems).values(
        priced.lines.map((l) => ({
          orderId: o.id,
          productId: l.productId!,
          qtyPacks: l.qtyPacks,
          packSize: l.packSize,
          qtyStems: l.qtyStems,
          unitPrice: l.unitPrice,
          priceRuleId: l.priceRuleId,
          lineTotal: l.lineTotal,
        })),
      );
    const summary = (xs: { name: string; qtyPacks: number }[]) => xs.map((x) => `${x.name} ${x.qtyPacks}`).join(", ");
    let n = await retotal(tx, o);
    await log(tx, o.id, actor, "edit", { payload: { items: { from: summary(items), to: summary(after) }, totalFrom: o.total, totalTo: n.total } });
    n = await reprice(tx, n, actor);
    await syncPrepaid(tx, n, actor);
  });

// «Замена цвета»: only to a color of the same type; the reserve moves to the substitute
export async function substituteItem(itemId: string, substituteId: string | null, note: string, actor: Actor) {
  const [it] = await db.select({ orderId: orderItems.orderId }).from(orderItems).where(eq(orderItems.id, itemId));
  if (!it) return { ok: false as const, error: "Строка заказа не найдена" };
  return mutate(it.orderId, async (tx, o) => {
    if (!EDITABLE.includes(o.status)) fail(`Заказ в статусе «${STATUS_LABEL[o.status]}» не изменить`);
    const items = await itemRows(tx, o.id);
    const item = items.find((i) => i.id === itemId)!;
    let sub: { id: string; name: string } | null = null;
    if (substituteId) {
      const [p] = await tx.select().from(products).where(eq(products.id, substituteId));
      if (!p || !p.isActive || p.id === item.productId || p.tulipType !== item.tulipType) fail("Замена — только на другой цвет того же типа");
      sub = p;
    }
    const after = items.map((i) => (i.id === itemId ? { ...i, substituteProductId: sub?.id ?? null, substituteName: sub?.name ?? null } : i));
    if (RESERVING.includes(o.status)) await checkStock(tx, o, stockLines(after));
    await tx
      .update(orderItems)
      .set({ substituteProductId: sub?.id ?? null, substitutionNote: sub ? note.trim() || null : null })
      .where(eq(orderItems.id, itemId));
    await log(tx, o.id, actor, "edit", { payload: { substitution: { item: item.name, from: item.substituteName, to: sub?.name ?? null, note: note.trim() } } });
  });
}

export async function setComments(orderId: string, set: { commentInternal: string; commentWaybill: string }) {
  await db.update(orders).set(set).where(eq(orders.id, orderId));
}

// ——— reads ———

// Order card (spec §5.3). Opening it reprices an unlocked order to today's grid.
export async function orderCard(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  await expireHolds();
  const exists = await run(() => db.transaction(async (tx) => void (await reprice(tx, await lockOrder(tx, id), null))));
  if (!exists.ok) return null;
  const [row] = await db.select().from(orders).innerJoin(clients, eq(clients.id, orders.clientId)).where(eq(orders.id, id));
  const [items, pays, events, season, receipts] = await Promise.all([
    itemRows(db, id),
    paysOf(db, id),
    db
      .select({ e: orderEvents, actor: users.name })
      .from(orderEvents)
      .leftJoin(users, eq(users.id, orderEvents.actorId))
      .where(eq(orderEvents.orderId, id))
      .orderBy(desc(orderEvents.createdAt)),
    getSeason(row.orders.seasonId),
    db.select({ id: paymentReceipts.paymentId }).from(paymentReceipts).innerJoin(payments, eq(payments.id, paymentReceipts.paymentId)).where(eq(payments.orderId, id)),
  ]);
  return {
    order: row.orders,
    client: row.clients,
    items,
    payments: pays,
    receipts: new Set(receipts.map((r) => r.id)), // payments with a «Чек»
    events,
    season: season!,
    money: money(row.orders.total, row.orders.prepaymentPct, pays),
  };
}

export type OrderCardData = NonNullable<Awaited<ReturnType<typeof orderCard>>>;

// The order as the WhatsApp templates see it (lib/templates.ts)
export function orderView({ order: o, client, items, payments: pays, season, money: m }: OrderCardData): OrderView {
  return {
    number: o.number,
    lines: items.map((i) => ({ name: i.substituteName ?? i.name, qtyPacks: i.qtyPacks, packSize: i.packSize, unitPrice: i.unitPrice, lineTotal: i.lineTotal })),
    discount: o.discountAmount,
    storageDays: o.storageFee ? storageDays(almatyDay(o.createdAt), o.pickupDate) : 0,
    storageFee: o.storageFee,
    total: o.total,
    pct: o.prepaymentPct,
    prepayment: m.prepayment,
    prepaymentDue: m.prepaymentDue,
    balance: m.balance,
    paid: m.paid,
    invoice: pays.filter((p) => p.status === "pending" && p.method === "kaspi_invoice").reduce((a, p) => a + p.amount, 0),
    // the order page has the card button (spec §20) while something is due and no Kaspi invoice is out
    payUrl:
      paymentProvider() && !pays.some((p) => p.status === "pending" && p.method === "kaspi_invoice") && dueOnline(o.status, m)
        ? `${process.env.SITE_URL ?? ""}/o/${o.publicToken}`
        : null,
    priceDay: (o.agreedClassic ?? o.agreedDouble) !== null ? null : almatyDay(o.priceLockedAt ?? new Date()),
    prepayOff: (o.agreedClassic ?? o.agreedDouble) !== null ? 0 : prepayDiscountPct(season.settings, o.prepaymentPct, almatyDay(o.priceLockedAt ?? new Date()), o.pickupDate),
    phone: prettyPhone(client.phone),
    holdUntil: holdEnd({ status: o.status, paid: m.paid, holdUntil: o.holdUntil }),
    pickupDate: o.pickupDate,
    pickupTime: o.pickupTime,
    pickupMethod: o.pickupMethod,
    pickupHours: hoursFor(season.settings, o.pickupDate),
    balanceDue: balanceDue(season.settings),
    bouquets: o.bouquets === null ? null : { count: o.bouquets, price: o.bouquetPrice ?? 0 },
  };
}

export const paidSql = sql<number>`coalesce((select sum(case when p.kind = 'refund' then -p.amount else p.amount end) from payments p where p.order_id = ${orders.id} and p.status = 'paid'), 0)::int`;
// packs of an order; a bouquet order has none, its `bouquets` says how many bouquets
export const packsSql = sql<number>`coalesce((select sum(i.qty_packs) from order_items i where i.order_id = ${orders.id} and ${orders.bouquets} is null), 0)::int`;

// Spec §5.4: by default active orders, nearest deadline first (hold, then pickup)
export async function orderList(f: { seasonId: string; statuses: Status[]; q: string; pickupDate?: string }) {
  await expireHolds();
  const q = f.q.trim();
  const digits = q.replace(/\D/g, "");
  return db
    .select({
      id: orders.id,
      number: orders.number,
      status: orders.status,
      total: orders.total,
      prepaymentPct: orders.prepaymentPct,
      holdUntil: orders.holdUntil,
      payReadyAt: orders.payReadyAt,
      pickupDate: orders.pickupDate,
      pickupTime: orders.pickupTime,
      pickupMethod: orders.pickupMethod,
      storageRequested: orders.storageRequested,
      paid: paidSql,
      packs: packsSql,
      bouquets: orders.bouquets,
      createdAt: orders.createdAt,
      updatedAt: orders.updatedAt,
      issuedAt: orders.issuedAt,
      name: clients.name,
      company: clients.company,
      phone: clients.phone,
    })
    .from(orders)
    .innerJoin(clients, eq(clients.id, orders.clientId))
    .where(
      and(
        eq(orders.seasonId, f.seasonId),
        f.statuses.length ? inArray(orders.status, f.statuses) : undefined,
        f.pickupDate ? eq(orders.pickupDate, f.pickupDate) : undefined,
        q
          ? or(
              ilike(orders.number, `%${q}%`),
              digits.length >= 4 ? ilike(sql`replace(${orders.number}, '-', '')`, `%${digits}%`) : undefined, // typed without the dash
              ilike(clients.name, `%${q}%`),
              ilike(clients.company, `%${q}%`),
              digits.length >= 4 ? ilike(clients.phone, `%${digits}%`) : undefined,
            )
          : undefined,
      ),
    )
    // next deadline: a running hold, otherwise the pickup day (a prepaid order's old hold_until means nothing)
    .orderBy(
      sql`coalesce(case when ${orders.status} = 'confirmed' and ${paidSql} <= 0 then ${orders.holdUntil} end, ${orders.pickupDate}::timestamptz) asc nulls last`,
      desc(orders.createdAt),
    );
}

export type OrderListRow = Awaited<ReturnType<typeof orderList>>[number];

// «Реестр выданных» (Алиям 17.12.2026): orders handed out from `from` to `to` (Almaty days, both included), as the evening
// check against the storekeeper's copies of the waybills; the waybill's number is the order's
export async function issuedBetween(from: string, to: string) {
  return db
    .select({ number: orders.number, name: clients.name, company: clients.company, phone: clients.phone, total: orders.total, issuedAt: orders.issuedAt })
    .from(orders)
    .innerJoin(clients, eq(clients.id, orders.clientId))
    .where(
      and(
        eq(orders.status, "issued"),
        sql`${orders.issuedAt} >= ${`${from}T00:00:00+05:00`}::timestamptz`,
        sql`${orders.issuedAt} < (${`${to}T00:00:00+05:00`}::timestamptz + interval '1 day')`,
      ),
    )
    .orderBy(asc(orders.issuedAt));
}

// Spec §5.5: orders to hand out on `day` with their lines, by pickup time, then number
export async function issueList(seasonId: string, day: string, statuses: Status[], q: string) {
  const rows = (await orderList({ seasonId, statuses, q, pickupDate: day })).sort(
    (a, b) => (a.pickupTime ?? "99").localeCompare(b.pickupTime ?? "99") || a.number.localeCompare(b.number),
  );
  const items = rows.length ? await itemRows(db, rows.map((r) => r.id)) : [];
  return rows.map((r) => ({ ...r, items: items.filter((i) => i.orderId === r.id) }));
}

// «Счета выставлены»: Kaspi invoices still awaited, oldest first
export async function pendingInvoices(seasonId: string) {
  return db
    .select({
      id: payments.id,
      amount: payments.amount,
      method: payments.method,
      invoiceRef: payments.invoiceRef,
      createdAt: payments.createdAt,
      orderId: orders.id,
      number: orders.number,
      name: clients.name,
      company: clients.company,
    })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .innerJoin(clients, eq(clients.id, orders.clientId))
    .where(and(eq(orders.seasonId, seasonId), eq(payments.status, "pending"), isNotNull(payments.orderId)))
    .orderBy(asc(payments.createdAt));
}
