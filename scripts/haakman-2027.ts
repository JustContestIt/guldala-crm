// One-off, 27.11.2026 (Tatiana via Nikita): the open season gets
//  1) the price grid by the whole order's size, one price for classic and double, «от 50 000 шт — договорная», minimum 150 шт;
//  2) the stock from Haakman's invoice minus 15 % (losses), one bulb = one stem, summed by color × type (the CRM's unit),
//     rounded down to whole packs; an active tulip product not in the invoice gets 0.
// Run again — nothing changes. Server: docker compose run --rm migrate npx tsx scripts/haakman-2027.ts [--dry]
// Local: npx tsx --env-file=.env scripts/haakman-2027.ts [--dry]
import { and, eq } from "drizzle-orm";
import { db, pg } from "@/db";
import * as s from "@/db/schema";
import type { TulipType } from "@/lib/calc";
import { almatyDay } from "@/lib/format";
import { currentSeason, stockInput } from "@/services/catalog";
import { availableStems } from "@/lib/calc";
import { COLORS, saveGrid, saveProduct, setStockTotal, type Color } from "@/services/settings";

const DRY = process.argv.includes("--dry");
const LOSS_PCT = 15;
const GRID = [
  [150, 390],
  [1_000, 350],
  [5_000, 330],
  [10_000, 320], // Tatiana's list has nothing for 30 000–49 999: this band runs up to the negotiable threshold
];
const MIN_ORDER = 150;
const NEGOTIABLE_FROM = 50_000;

// Haakman Flowerbulbs invoice (Nikita's screenshot of 27.11.2026): bulbs per line, a variety may come in two sizes
const INVOICE: [string, number][] = [
  ["Argos", 12_000],
  ["Avant Garde", 8_000],
  ["Avant Garde", 3_960],
  ["Barre Alta", 150],
  ["Body Builder", 6_000],
  ["Bullit", 8_000],
  ["Cheers", 8_400],
  ["Columbus", 7_940],
  ["Delta Storm", 8_000],
  ["First Class", 6_000],
  ["First Star", 15_000],
  ["Fortress", 15_000],
  ["Fun For Two", 9_600],
  ["Gabriella", 950],
  ["Hennie van der Most", 6_600],
  ["Icoon", 2_600],
  ["Light Pink Prince", 150],
  ["Mariage", 2_250],
  ["Memphis", 350],
  ["Mosni", 600],
  ["Novi Sun", 500],
  ["Novi Sun", 4_800],
  ["Mrs. Medvedeva", 14_000],
  ["Pink Twist", 15_000],
  ["Polar Bear", 19_500],
  ["Polar Bear", 1_300],
  ["Roman Empire", 2_850],
  ["Sissi", 2_000],
  ["Strong Gold", 20_000],
  ["Strong Love", 20_000],
  ["Strong Love", 12_000],
  ["Tresor", 15_000],
  ["Tresor", 8_000],
];

// The stock line of each variety, as the site sells it (site/content/varieties.ts: the first shade, cream → white)
const LINE: Record<string, [Color, TulipType]> = {
  Argos: ["pink", "classic"],
  "Avant Garde": ["white", "double"],
  "Barre Alta": ["pink", "classic"],
  "Body Builder": ["red", "classic"],
  Bullit: ["purple", "classic"],
  Cheers: ["yellow", "classic"],
  Columbus: ["pink", "double"],
  "Delta Storm": ["orange", "classic"],
  "First Class": ["pink", "classic"],
  "First Star": ["red", "classic"],
  Fortress: ["purple", "classic"],
  "Fun For Two": ["white", "classic"],
  Gabriella: ["pink", "classic"],
  "Hennie van der Most": ["red", "classic"],
  Icoon: ["orange", "double"],
  "Light Pink Prince": ["pink", "classic"],
  Mariage: ["pink", "double"],
  Memphis: ["pink", "classic"],
  Mosni: ["pink", "classic"],
  "Novi Sun": ["yellow", "classic"],
  "Mrs. Medvedeva": ["white", "classic"],
  "Pink Twist": ["pink", "classic"],
  "Polar Bear": ["white", "classic"],
  "Roman Empire": ["red", "classic"],
  Sissi: ["pink", "classic"],
  "Strong Gold": ["yellow", "classic"],
  "Strong Love": ["red", "classic"],
  Tresor: ["pink", "classic"],
};

const must = <T extends { ok: boolean }>(r: T, what: string) => {
  if (!r.ok) throw new Error(`${what}: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};
const cap = (x: string) => x[0].toUpperCase() + x.slice(1);

async function main() {
  const season = await currentSeason();
  if (!season || season.status !== "open") throw new Error("no open season");
  const [owner] = await db.select().from(s.users).where(eq(s.users.role, "owner")).limit(1);
  if (!owner) throw new Error("no owner user");
  console.log(`season «${season.name}»${DRY ? " — DRY RUN, nothing is written" : ""}`);

  // 1. prices and terms: one period from the day orders open (or today, if later) to the last pickup day
  const from = [season.ordersOpenFrom, almatyDay(new Date())].sort()[0];
  const rows = GRID.map(([minStems, pricePerStem]) => ({ dateFrom: from, dateTo: season.pickupTo, minStems, pricePerStem }));
  console.log("grid:", rows.map((r) => `от ${r.minStems} — ${r.pricePerStem}`).join(", "), `(${from}…${season.pickupTo})`);
  if (!DRY) {
    must(await saveGrid(season.id, rows), "grid");
    await db
      .update(s.seasons)
      .set({ settings: { ...season.settings, min_order_stems: MIN_ORDER, negotiable_from_stems: NEGOTIABLE_FROM } })
      .where(eq(s.seasons.id, season.id));
  }

  // 2. stock: bulbs by color × type, minus 15 %, whole packs
  const want = new Map<string, { color: Color; type: TulipType; bulbs: number; varieties: string[] }>();
  for (const [name, bulbs] of INVOICE) {
    const [color, type] = LINE[name] ?? (() => { throw new Error(`no color for ${name}`); })(); // prettier-ignore
    const w = want.get(`${color}|${type}`) ?? { color, type, bulbs: 0, varieties: [] };
    w.bulbs += bulbs;
    if (!w.varieties.includes(name)) w.varieties.push(name);
    want.set(`${color}|${type}`, w);
  }
  const total = INVOICE.reduce((a, [, n]) => a + n, 0);
  console.log(`invoice: ${total} bulbs, minus ${LOSS_PCT} % = ${Math.floor((total * (100 - LOSS_PCT)) / 100)}`);

  const products = await db.select().from(s.products).where(and(eq(s.products.line, "tulpan"), eq(s.products.isActive, true)));
  const before = availableStems(await stockInput(season.id));
  const totalOf = async (productId: string) => {
    const input = await stockInput(season.id);
    const plan = input.plans.find((p) => p.productId === productId)?.plannedStems ?? 0;
    return plan + input.adjustments.filter((a) => a.productId === productId).reduce((a, x) => a + x.deltaStems, 0);
  };
  const reason = `Поставка Haakman минус ${LOSS_PCT} % (27.11.2026)`;
  const report: string[][] = [];

  for (const w of want.values()) {
    let p = products.find((x) => x.color === w.color && x.tulipType === w.type);
    const name = p?.name ?? `${cap(COLORS[w.color])} ${w.type === "classic" ? "классический" : "махровый"}`;
    const varieties = w.varieties.join(", ");
    if (!DRY) {
      const id = must(await saveProduct(p?.id ?? null, { name, tulipType: w.type, color: w.color, varieties, isActive: true, sortOrder: p?.sortOrder ?? 99 }), name).id;
      [p] = await db.select().from(s.products).where(eq(s.products.id, id));
    }
    const packSize = p?.packSize ?? season.settings.pack_size;
    const packs = Math.floor((w.bulbs * (100 - LOSS_PCT)) / 100 / packSize);
    const was = p ? await totalOf(p.id) : 0;
    if (!DRY) must(await setStockTotal(season.id, p!.id, packs, reason, owner.id), name);
    report.push([name + (p ? "" : " (новый)"), String(w.bulbs), String(was), String(packs * packSize), varieties]);
  }
  for (const p of products.filter((x) => !want.has(`${x.color}|${x.tulipType}`))) {
    const was = await totalOf(p.id);
    if (!DRY && was !== 0) must(await setStockTotal(season.id, p.id, 0, `${reason}: в поставке нет`, owner.id), p.name);
    report.push([p.name, "0", String(was), "0", "нет в поставке"]);
  }

  const after = availableStems(await stockInput(season.id));
  console.log("\nтовар | луковиц | было шт | стало шт | свободно до → после | сорта");
  for (const [name, bulbs, was, now, varieties] of report) {
    const p = (await db.select().from(s.products).where(eq(s.products.name, name.replace(" (новый)", ""))))[0];
    const free = p ? `${before.get(p.id) ?? 0} → ${after.get(p.id) ?? 0}` : "—";
    console.log(`${name} | ${bulbs} | ${was} | ${now} | ${free} | ${varieties}`);
    if (p && (after.get(p.id) ?? 0) < 0) console.log(`  ВНИМАНИЕ: брони больше, чем на складе`);
  }
}

main()
  .then(() => pg.end())
  .catch(async (e) => {
    console.error(e);
    await pg.end();
    process.exit(1);
  });
