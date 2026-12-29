// Price, stock and order rules of spec §9 as pure functions: the server and the calculator in the browser use the same code.
import { hoursFor, negotiableFrom, parseHours, prepayDiscountTerms, type SeasonSettings } from "./settings";

export type TulipType = "classic" | "double";
export type Status = "new" | "confirmed" | "prepaid" | "ready" | "issued" | "expired" | "cancelled";

// Only these statuses hold flowers (spec §7)
export const RESERVING: Status[] = ["confirmed", "prepaid", "ready"];

// One row of the grid: from `minStems` flowers in the whole order, in a period of order days (Tatiana 27.11.2026, price
// by the order's size). It is the classic's price; a double takes it too unless the season has its own (stemPrice)
export type Rule = {
  id: string;
  dateFrom: string; // YYYY-MM-DD, inclusive
  dateTo: string;
  minStems: number;
  pricePerStem: number;
};

// The band an order of `stems` reaches on `day`: the biggest «от N шт» not above it. An order below the smallest band
// takes that band (the minimum is min_order_stems' job, orderProblems); null when no period holds the day
export function findRule(rules: Rule[], day: string, stems: number): Rule | null {
  const on = rules.filter((r) => r.dateFrom <= day && day <= r.dateTo).sort((a, b) => a.minStems - b.minStems);
  return on.filter((r) => r.minStems <= stems).at(-1) ?? on[0] ?? null;
}

// «Пионовидные 450 ₸ при любом объёме» (Алиям 09.12.2026): a double costs the season's fixed price, a classic the band
// the whole order reaches, classic and double flowers counted together; 0 = no fixed price, doubles by the grid
export const stemPrice = (rule: Rule, type: TulipType, doublePrice: number) => (type === "double" && doublePrice > 0 ? doublePrice : rule.pricePerStem);

// The manager's own price of one tulip in an order, per type (Nikita 30.12.2026); null = by the rules above
export type Agreed = Record<TulipType, number | null>;
export const agreedProblem = (a: Agreed) => (Object.values(a).some((v) => v !== null && !(Number.isInteger(v) && v > 0)) ? "Договорная цена — целое число тенге больше нуля" : null);

export const prepaymentAmount = (total: number, pct: number) => Math.ceil((total * pct) / 100);

// The fridge until pickup is paid by the day, counted from the day the order is placed (Nikita 24.10.2026)
export const storageDays = (orderDay: string, pickupDate: string | null) =>
  pickupDate ? Math.max(0, Math.round((Date.parse(pickupDate) - Date.parse(orderDay)) / 86_400_000)) : 0;

// The grid price is one for any prepayment; only 100 % paid at least N days before pickup takes a discount off it
// (review 12.11.2026, Ц1–Ц2). Counted from the price day to the pickup date; no date yet, no discount
export function prepayDiscountPct(s: SeasonSettings, pct: number, day: string, pickupDate: string | null) {
  const t = prepayDiscountTerms(s);
  return pct === 100 && t.pct > 0 && pickupDate && storageDays(day, pickupDate) >= t.days ? t.pct : 0;
}
export const discounted = (price: number, offPct: number) => Math.round((price * (100 - offPct)) / 100);
export const discountAmount = (subtotal: number, pct: number) => Math.floor((subtotal * pct) / 100);

// 0 = «без предоплаты»: the manager's choice only (call 14.12.2026), services/orders.ts refuses it from the site and the bot
// The manager may set any whole percent for one order (Алиям 17.12.2026); the site and the bot keep the season's steps
export const isValidPct = (pct: number, s: SeasonSettings, manager = false) =>
  manager
    ? Number.isInteger(pct) && pct >= 0 && pct <= 100
    : pct === 0 ||
      (Number.isInteger(pct) && pct >= s.prepayment_min_pct && pct <= s.prepayment_max_pct && (pct - s.prepayment_min_pct) % s.prepayment_step === 0);
export const pctRule = (s: SeasonSettings, manager = false) =>
  manager ? "Предоплата — целое число от 0 до 100 %" : `Предоплата — от ${s.prepayment_min_pct} до ${s.prepayment_max_pct} % с шагом ${s.prepayment_step}`;

// Periods either match or don't touch, and a period has one price per «от N шт»
export function gridProblems(rules: Omit<Rule, "id">[]): string[] {
  const out: string[] = [];
  rules.forEach((r, i) => {
    const n = i + 1;
    if (!(r.dateFrom <= r.dateTo)) out.push(`Строка ${n}: дата «с» позже даты «по»`);
    if (!(Number.isInteger(r.minStems) && r.minStems > 0)) out.push(`Строка ${n}: «от, шт» — целое число больше нуля`);
    if (!(Number.isInteger(r.pricePerStem) && r.pricePerStem > 0)) out.push(`Строка ${n}: цена должна быть целым числом больше нуля`);
    rules.slice(i + 1).forEach((o, j) => {
      const same = o.dateFrom === r.dateFrom && o.dateTo === r.dateTo;
      if (same ? o.minStems === r.minStems : r.dateFrom <= o.dateTo && o.dateFrom <= r.dateTo)
        out.push(`Строки ${n} и ${i + j + 2} пересекаются: ${same ? "одно «от, шт» дважды" : "периоды накладываются"}`);
    });
  });
  return out;
}

export type StockInput = {
  plans: { productId: string; plannedStems: number }[];
  adjustments: { productId: string; deltaStems: number }[];
  items: { productId: string; substituteProductId: string | null; qtyStems: number; issuedStems: number; status: Status }[];
};

// available = plan + adjustments − reserved (confirmed/prepaid/ready) − issued; a substituted line counts against the substitute
export function availableStems({ plans, adjustments, items }: StockInput): Map<string, number> {
  const m = new Map<string, number>();
  const add = (id: string, n: number) => m.set(id, (m.get(id) ?? 0) + n);
  for (const p of plans) add(p.productId, p.plannedStems);
  for (const a of adjustments) add(a.productId, a.deltaStems);
  for (const it of items) {
    const id = it.substituteProductId ?? it.productId;
    if (RESERVING.includes(it.status)) add(id, -it.qtyStems);
    // handed out is gone, also from an order cancelled after a partial shipment (review 09.11.2026, К20)
    else add(id, -it.issuedStems);
  }
  return m;
}

export type Line = { productId: string | null; tulipType: TulipType; qtyPacks: number; packSize: number };
export type Priced = { qtyStems: number; unitPrice: number; priceRuleId: string; lineTotal: number };

export const stemsOf = (lines: { qtyPacks: number; packSize: number }[]) => lines.reduce((a, l) => a + l.qtyPacks * l.packSize, 0);

// Prices every line by the band the whole order reaches on `day` (`orderStems`: the order after an edit, when only
// the added lines are priced here), a double by `doublePrice` if the season has one, `offPct` off (prepayDiscountPct);
// an `agreed` price is final: no grid, no discount;
// `missing` = no price on that day; `saved` is what the discount takes off
export function priceLines<L extends Line>(
  lines: L[],
  rules: Rule[],
  day: string,
  { offPct = 0, orderStems = stemsOf(lines), doublePrice = 0, agreed }: { offPct?: number; orderStems?: number; doublePrice?: number; agreed?: Agreed } = {},
) {
  const rule = findRule(rules, day, orderStems);
  if (!rule) return { lines: [] as (L & Priced)[], subtotal: 0, missing: true, validUntil: null, saved: 0 };
  let saved = 0;
  const priced = lines.map((l) => {
    const qtyStems = l.qtyPacks * l.packSize;
    const own = agreed?.[l.tulipType];
    const full = own ?? stemPrice(rule, l.tulipType, doublePrice);
    const unitPrice = own ?? discounted(full, offPct);
    saved += qtyStems * (full - unitPrice);
    return { ...l, qtyStems, unitPrice, priceRuleId: rule.id, lineTotal: qtyStems * unitPrice };
  });
  return {
    lines: priced,
    subtotal: priced.reduce((a, l) => a + l.lineTotal, 0),
    missing: false,
    validUntil: rule.dateTo as string | null,
    saved,
  };
}

// «От N шт цена договорная» (Tatiana 27.11.2026; 30 000 since 09.12.2026): the site and the bot don't take such an order, Tatiana does
export const negotiable = (s: SeasonSettings, stems: number) => {
  const from = negotiableFrom(s);
  return from > 0 && stems >= from;
};

const packs = (n: number) => `${n} пач.`;

export type OrderCheck = {
  lines: (Line & { name: string })[];
  settings: SeasonSettings;
  pct: number;
  manager?: boolean; // any whole % (isValidPct)
  pickupDate: string | null;
  pickupTime: string | null; // "HH:MM"
  pickupFrom: string;
  pickupTo: string;
};

// Form-level rules of spec §9: the order can't be saved while any of these hold
export function orderProblems(o: OrderCheck): string[] {
  const s = o.settings;
  const out: string[] = [];
  if (!o.lines.length) out.push("Добавьте хотя бы одну строку");
  if (o.lines.some((l) => !Number.isInteger(l.qtyPacks) || l.qtyPacks < 1)) out.push("Количество — целое число пачек, от 1");
  if (s.min_order_scope === "total") {
    const stems = o.lines.reduce((a, l) => a + l.qtyPacks * l.packSize, 0);
    if (o.lines.length && stems < s.min_order_stems) out.push(`Минимальный заказ — ${s.min_order_stems} шт, сейчас ${stems}`);
  } else {
    for (const l of o.lines)
      if (l.qtyPacks * l.packSize < s.min_order_stems) out.push(`${l.name}: минимум ${s.min_order_stems} шт на цвет`);
  }
  if (!isValidPct(o.pct, s, o.manager)) out.push(pctRule(s, o.manager));
  if (o.pickupDate && (o.pickupDate < o.pickupFrom || o.pickupDate > o.pickupTo)) out.push("Дата выдачи вне окна выдачи сезона");
  if (o.pickupTime) {
    const hours = parseHours(hoursFor(s, o.pickupDate));
    if (hours && (o.pickupTime < hours[0] || o.pickupTime > hours[1])) out.push(`Время выдачи — ${hoursFor(s, o.pickupDate)}`);
  }
  return out;
}

// "Красный классический — свободно 7 пач., запрошено 10" for every product short of stock
export function shortages(lines: { productId: string; name: string; qtyStems: number; packSize: number }[], available: Map<string, number>) {
  const want = new Map<string, { name: string; stems: number; packSize: number }>();
  for (const l of lines) {
    const w = want.get(l.productId) ?? { name: l.name, stems: 0, packSize: l.packSize };
    w.stems += l.qtyStems;
    want.set(l.productId, w);
  }
  const out: string[] = [];
  for (const [id, w] of want) {
    const free = Math.max(0, available.get(id) ?? 0);
    // packSize 1: counted in flowers (a bouquet order, Nikita 15.12.2026)
    if (w.stems > free)
      out.push(w.packSize === 1 ? `${w.name} — свободно ${free} шт, запрошено ${w.stems} шт` : `${w.name} — свободно ${packs(Math.floor(free / w.packSize))}, запрошено ${w.stems / w.packSize}`);
  }
  return out;
}

export type Pay = { kind: "prepayment" | "balance" | "refund"; status: "pending" | "paid" | "cancelled"; amount: number };

export const paidAmount = (payments: Pay[]) =>
  payments.reduce((a, p) => (p.status !== "paid" ? a : p.kind === "refund" ? a - p.amount : a + p.amount), 0);

export function money(total: number, pct: number, payments: Pay[]) {
  const paid = paidAmount(payments);
  const prepayment = prepaymentAmount(total, pct);
  return {
    paid,
    prepayment,
    prepaymentDue: Math.max(0, prepayment - paid),
    balance: Math.max(0, total - paid),
    prepaid: paid >= prepayment,
    paidInFull: paid >= total,
  };
}

// What the client pays online now (spec §20): the prepayment still due of a booking, the balance once it's in; 0 = nothing
export const dueOnline = (status: Status, m: { prepaymentDue: number; balance: number }) =>
  status === "confirmed" ? m.prepaymentDue : status === "prepaid" || status === "ready" ? m.balance : 0;
