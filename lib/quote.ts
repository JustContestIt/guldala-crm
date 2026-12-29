// What the calculator and the order form show while Tatiana types: same rules the server applies on save
import { negotiable, orderProblems, prepayDiscountPct, prepaymentAmount, priceLines, shortages, stemsOf, storageDays, type Agreed, type Rule, type TulipType } from "./calc";
import { numbered } from "./format";
import { doublePrice, type SeasonSettings } from "./settings";

export type ProductOpt = { id: string; name: string; number: number | null; tulipType: TulipType; packSize: number; freeStems: number; color: string | null; group: string }; // group: «Белые классические»
export type LineState = { key: string; packs: number }; // key: product id, or "classic" / "double" for «any color»
export const ANY: Record<TulipType, string> = { classic: "Классика, любой цвет", double: "Пионовидные, любой цвет" };

export function computeQuote(a: {
  lines: LineState[];
  products: ProductOpt[];
  rules: Rule[];
  settings: SeasonSettings;
  today: string;
  pct: number;
  manager?: boolean; // «Вручную»: any whole % (isValidPct)
  date: string | null;
  pickupFrom: string;
  pickupTo: string;
  storage?: boolean; // the fridge until pickup, by the day from today
  agreed?: Agreed; // «Вручную»: the manager's own price of a tulip
}) {
  const byId = new Map(a.products.map((p) => [p.id, p]));
  const rows = a.lines.map((l) => {
    const p = byId.get(l.key);
    const tulipType = p?.tulipType ?? (l.key as TulipType);
    return { productId: p?.id ?? null, tulipType, qtyPacks: l.packs, packSize: p?.packSize ?? a.settings.pack_size, name: p ? numbered(p.name, p.number) : ANY[tulipType] };
  });
  const off = prepayDiscountPct(a.settings, a.pct, a.today, a.date);
  const dbl = doublePrice(a.settings);
  const priced = priceLines(rows, a.rules, a.today, { offPct: off, doublePrice: dbl, agreed: a.agreed });
  const grid = priceLines(rows, a.rules, a.today, { doublePrice: dbl, agreed: a.agreed });
  const days = a.storage ? storageDays(a.today, a.date) : 0;
  const storageFee = days * a.settings.storage_fee_per_day;
  const total = priced.subtotal + storageFee;
  const withColor = rows.filter((r) => r.productId);
  return {
    rows,
    priced,
    // lines at the grid price; the discount is its own line under them, so the client sees what the 100 % saved
    prices: rows.map((_, i) => grid.lines[i] ?? null),
    discount: { pct: off, amount: priced.saved }, // «Скидка 10 % за 100 % предоплату» (review 12.11.2026, Ц4)
    storage: { days, fee: storageFee },
    total,
    prepayment: prepaymentAmount(total, a.pct),
    problems: orderProblems({ lines: rows, settings: a.settings, pct: a.pct, manager: a.manager, pickupDate: a.date, pickupTime: null, pickupFrom: a.pickupFrom, pickupTo: a.pickupTo }),
    shortages: shortages(
      withColor.map((r) => ({ productId: r.productId!, name: r.name, qtyStems: r.qtyPacks * r.packSize, packSize: r.packSize })),
      new Map(a.products.map((p) => [p.id, p.freeStems])),
    ),
    allColored: rows.length > 0 && withColor.length === rows.length,
    negotiable: negotiable(a.settings, stemsOf(rows)), // «от N шт цена договорная»: the grid price is only a start
  };
}
