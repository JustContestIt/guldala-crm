// Settings screen (spec §5.8): seasons, price grid, colors, stock plan. Owner only — checked in the actions.
import { and, asc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { appState, orderItems, orders, priceRules, products, seasons, stockAdjustments, stockPlans } from "@/db/schema";
import { gridProblems, type TulipType } from "@/lib/calc";
import type { GridRule } from "@/lib/grid";
import { DEFAULT_SETTINGS, parseHours, type SeasonSettings } from "@/lib/settings";
import { currentSeason, getSeason } from "./catalog";

type Res = { ok: true } | { ok: false; error: string };
const ok: Res = { ok: true };
const no = (error: string) => ({ ok: false as const, error });

// app_state: small app-wide facts — the WhatsApp channel, the last webhook, the assistant's settings. A save merges keys.
export const saveState = (key: string, value: Record<string, unknown>) =>
  db
    .insert(appState)
    .values({ key, value })
    .onConflictDoUpdate({ target: appState.key, set: { value: sql`${appState.value} || excluded.value`, updatedAt: new Date() } });

export async function readState(key: string) {
  const [row] = await db.select({ value: appState.value }).from(appState).where(eq(appState.key, key));
  return row?.value ?? {};
}

export type SeasonFields = { name: string; ordersOpenFrom: string; peakDate: string; pickupFrom: string; pickupTo: string };

function seasonProblem(f: SeasonFields, s: SeasonSettings) {
  if (!f.name) return "Название сезона";
  if (!(f.ordersOpenFrom && f.peakDate && f.pickupFrom && f.pickupTo)) return "Заполните все даты";
  if (!(f.pickupFrom <= f.pickupTo)) return "Окно выдачи: «с» позже «по»";
  if (!(f.ordersOpenFrom <= f.pickupFrom)) return "Приём заказов должен начаться до выдачи";
  const ints = [s.pack_size, s.min_order_stems, s.hold_days, s.prepayment_min_pct, s.prepayment_max_pct, s.prepayment_step, s.stock_few_below_pct];
  if (ints.some((n) => !Number.isInteger(n) || n < 1)) return "Числовые параметры — целые числа больше нуля";
  if (!Number.isInteger(s.storage_fee_per_day) || s.storage_fee_per_day < 0) return "Холодильник — целое число тенге в сутки, 0 — бесплатно";
  if (!Number.isInteger(s.white_max_stems) || s.white_max_stems < 0) return "Лимит белых — целое число штук, 0 — без лимита";
  if (s.prepayment_min_pct > s.prepayment_max_pct || s.prepayment_max_pct > 100) return "Предоплата: от ≤ до ≤ 100";
  if ((s.prepayment_max_pct - s.prepayment_min_pct) % s.prepayment_step) return "Шаг предоплаты должен укладываться между «от» и «до»";
  if (!parseHours(s.pickup_hours) || !parseHours(s.pickup_hours_peak)) return "Часы выдачи в виде 08:00–18:00";
  if (s.peak_hours_from && (s.peak_hours_from < f.pickupFrom || s.peak_hours_from > f.pickupTo)) return "Пиковые часы — внутри окна выдачи";
  return null;
}

export async function createSeason(f: SeasonFields): Promise<Res & { id?: string }> {
  const settings = { ...DEFAULT_SETTINGS, peak_hours_from: f.pickupTo };
  const p = seasonProblem(f, settings);
  if (p) return no(p);
  const [s] = await db.insert(seasons).values({ ...f, settings }).returning({ id: seasons.id });
  return { ok: true, id: s.id };
}

// The pack size is set on the Склад (setPackSize), so the season form keeps the one it has
// The pack lives on the Склад, the 100 % discount by the price grid: the season form keeps what it doesn't show
export type SeasonForm = Omit<SeasonSettings, "pack_size" | "full_prepay_discount_pct" | "full_prepay_min_days" | "negotiable_from_stems" | "double_price_per_stem">;

export async function updateSeason(id: string, f: SeasonFields, form: SeasonForm): Promise<Res> {
  const cur = await getSeason(id);
  if (!cur) return no("Сезон не найден");
  const settings: SeasonSettings = { ...DEFAULT_SETTINGS, ...cur.settings, ...form, pack_size: cur.settings.pack_size };
  const p = seasonProblem(f, settings);
  if (p) return no(p);
  await db.update(seasons).set({ ...f, settings }).where(eq(seasons.id, id));
  return ok;
}

// Above the price grid: «Скидка за 100 % предоплату» (review 12.11.2026, Ц2), 0 % turns it off; «Цена договорная от, шт»
// (Tatiana 27.11.2026), 0 — never; «Пионовидные, ₸ за штуку» (Алиям 09.12.2026), 0 — by the grid like classics
export async function setPriceTerms(seasonId: string, pct: number, days: number, negotiableFrom: number, doublePrice: number): Promise<Res> {
  if (!Number.isInteger(pct) || pct < 0 || pct > 50) return no("Скидка — целое число от 0 до 50 %");
  if (!Number.isInteger(days) || days < 0 || days > 365) return no("Дней до выдачи — целое число от 0 до 365");
  if (!Number.isInteger(negotiableFrom) || negotiableFrom < 0) return no("Цена договорная от — целое число штук, 0 — никогда");
  if (!Number.isInteger(doublePrice) || doublePrice < 0) return no("Цена пионовидных — целое число тенге, 0 — как у классических");
  const season = await getSeason(seasonId);
  if (!season) return no("Сезон не найден");
  await db
    .update(seasons)
    .set({ settings: { ...season.settings, full_prepay_discount_pct: pct, full_prepay_min_days: days, negotiable_from_stems: negotiableFrom, double_price_per_stem: doublePrice } })
    .where(eq(seasons.id, seasonId));
  return ok;
}

// «Цветков в пачке» on the Склад (review 09.11.2026, К9): the season's pack and every tulip product's, so new orders,
// the site and the bot count by it. Lines of orders already placed keep the pack they were sold in; stock stays in stems.
export async function setPackSize(seasonId: string, n: number): Promise<Res> {
  if (!Number.isInteger(n) || n < 1 || n > 1000) return no("Цветков в пачке — целое число больше нуля");
  const season = await getSeason(seasonId);
  if (!season) return no("Сезон не найден");
  await db.transaction(async (tx) => {
    await tx.update(seasons).set({ settings: { ...season.settings, pack_size: n } }).where(eq(seasons.id, seasonId));
    await tx.update(products).set({ packSize: n }).where(eq(products.line, "tulpan"));
  });
  return ok;
}

// One open season at a time: it is the one orders go into
export async function setSeasonStatus(id: string, status: "planning" | "open" | "closed"): Promise<Res> {
  if (status === "open") {
    const [other] = await db.select().from(seasons).where(and(eq(seasons.status, "open"), ne(seasons.id, id)));
    if (other) return no(`Сначала закройте сезон «${other.name}»`);
  }
  await db.update(seasons).set({ status }).where(eq(seasons.id, id));
  return ok;
}

const ruleKey = (r: GridRule) => `${r.dateFrom}|${r.dateTo}|${r.minStems}`;

// Replaces the season grid. A rule with the same period and «от, шт» keeps its id (order items point at it).
export async function saveGrid(seasonId: string, rows: GridRule[]): Promise<Res> {
  const problems = gridProblems(rows);
  if (problems.length) return no(problems.join(". "));
  await db.transaction(async (tx) => {
    const existing = new Map((await tx.select().from(priceRules).where(eq(priceRules.seasonId, seasonId))).map((r) => [ruleKey(r), r]));
    const keep: string[] = [];
    for (const r of rows) {
      const e = existing.get(ruleKey(r));
      if (!e) await tx.insert(priceRules).values({ ...r, seasonId });
      else {
        keep.push(e.id);
        if (e.pricePerStem !== r.pricePerStem) await tx.update(priceRules).set({ pricePerStem: r.pricePerStem }).where(eq(priceRules.id, e.id));
      }
    }
    const gone = [...existing.values()].filter((e) => !keep.includes(e.id)).map((e) => e.id);
    if (gone.length) await tx.delete(priceRules).where(inArray(priceRules.id, gone));
  });
  return ok;
}

// The site's colors (site/content/colors.ts): the site and the bot show a product only in one of them
// cream is its own line and lilac, violet and purple are one «пурпурный» (the client's list of 09.12.2026)
export const COLORS = { red: "красный", white: "белый", cream: "сливочный", pink: "розовый", yellow: "жёлтый", purple: "пурпурный", orange: "оранжевый" } as const;
export type Color = keyof typeof COLORS;

export type ProductFields = { name: string; tulipType: TulipType; color: Color; varieties: string; isActive: boolean; sortOrder: number };

export async function saveProduct(id: string | null, f: ProductFields): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (!f.name) return no("Название товара");
  if (!Number.isInteger(f.sortOrder)) return no("Порядок — целое число");
  // the site and the bot find a product by color × type: a second one on sale with the same pair would never show
  if (f.isActive) {
    const [twin] = await db
      .select({ name: products.name })
      .from(products)
      .where(and(eq(products.isActive, true), eq(products.color, f.color), eq(products.tulipType, f.tulipType), id ? ne(products.id, id) : undefined));
    if (twin) return no(`«${twin.name}» уже продаётся в этом цвете и типе — впишите сорт в него`);
  }
  const values = { ...f, varieties: f.varieties || null };
  if (id) {
    await db.update(products).set(values).where(eq(products.id, id));
    return { ok: true, id };
  }
  const [p] = await db
    .insert(products)
    .values({ ...values, line: "tulpan", unit: "stem", packSize: (await currentSeason())?.settings.pack_size ?? DEFAULT_SETTINGS.pack_size })
    .returning({ id: products.id });
  return { ok: true, id: p.id };
}

// Delete for good (review 09.11.2026, К10): only a product no order ever had, cancelled and issued included —
// those orders would lose their lines. Its own stock records go with it.
export async function deleteProduct(id: string): Promise<Res> {
  const used = await db
    .selectDistinct({ number: orders.number })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(or(eq(orderItems.productId, id), eq(orderItems.substituteProductId, id)))
    .orderBy(asc(orders.number));
  if (used.length) {
    const list = used.slice(0, 10).map((u) => u.number).join(", ") + (used.length > 10 ? ` и ещё ${used.length - 10}` : "");
    return no(`Товар есть в заказах ${list} — удалить нельзя, иначе они сломаются. Снимите «В продаже»: товар скроется с сайта и из бота`);
  }
  await db.transaction(async (tx) => {
    await tx.delete(stockAdjustments).where(eq(stockAdjustments.productId, id));
    await tx.delete(stockPlans).where(eq(stockPlans.productId, id));
    await tx.delete(products).where(eq(products.id, id));
  });
  return ok;
}

// The plan is typed while the season is being planned or for a color without a plan; later changes are adjustments
export async function setPlans(seasonId: string, packs: Map<string, number>): Promise<Res> {
  const season = await getSeason(seasonId);
  if (!season) return no("Сезон не найден");
  if ([...packs.values()].some((n) => !Number.isInteger(n) || n < 0)) return no("План — целое число пачек");
  const ids = [...packs.keys()];
  const ps = await db.select().from(products).where(inArray(products.id, ids));
  const existing = await db.select().from(stockPlans).where(and(eq(stockPlans.seasonId, seasonId), inArray(stockPlans.productId, ids)));
  const stems = (id: string) => packs.get(id)! * ps.find((p) => p.id === id)!.packSize;
  if (season.status !== "planning" && existing.some((e) => stems(e.productId) !== e.plannedStems))
    return no("Сезон открыт: план меняется только корректировкой с причиной");
  for (const p of ps) {
    const plannedStems = stems(p.id);
    await db
      .insert(stockPlans)
      .values({ seasonId, productId: p.id, plannedStems })
      .onConflictDoUpdate({ target: [stockPlans.seasonId, stockPlans.productId], set: { plannedStems } });
  }
  return ok;
}

// «Всего пачек» on the «Товары» page: no plan yet → the plan; otherwise the difference to plan + adjustments is one adjustment with its reason
export async function setStockTotal(seasonId: string, productId: string, packs: number, reason: string, userId: string): Promise<Res> {
  if (!Number.isInteger(packs) || packs < 0) return no("Количество — целое число пачек");
  const [p] = await db.select().from(products).where(eq(products.id, productId));
  if (!p) return no("Товар не найден");
  const [plan] = await db.select().from(stockPlans).where(and(eq(stockPlans.seasonId, seasonId), eq(stockPlans.productId, productId)));
  if (!plan) return setPlans(seasonId, new Map([[productId, packs]]));
  const [{ adjusted }] = await db
    .select({ adjusted: sql<number>`coalesce(sum(${stockAdjustments.deltaStems}), 0)::int` })
    .from(stockAdjustments)
    .where(and(eq(stockAdjustments.seasonId, seasonId), eq(stockAdjustments.productId, productId)));
  const delta = packs * p.packSize - (plan.plannedStems + adjusted);
  return delta ? addAdjustment(seasonId, productId, delta, reason, userId) : ok;
}

export async function addAdjustment(seasonId: string, productId: string, deltaStems: number, reason: string, userId: string): Promise<Res> {
  if (!Number.isInteger(deltaStems) || deltaStems === 0) return no("Корректировка — целое число штук, не ноль");
  if (!reason) return no("Укажите причину корректировки");
  await db.insert(stockAdjustments).values({ seasonId, productId, deltaStems, reason, createdBy: userId });
  return ok;
}
