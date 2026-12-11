// One-off, 09.12.2026 (Алиям's list and the December price list in the client chat): the open season gets
//  1) «договорная» from 30 000 шт and the doubles' own price, 450 ₸ at any order size (the grid itself stays);
//  2) the stock by her list of varieties (stems, the 15 % loss already taken off), summed by color × type (the CRM's unit)
//     and rounded down to whole packs. Cream is a color of its own now; lilac, violet and purple are one «пурпурный»
//     (Argos and Mosni move there from pink). An active tulip product with no variety in the list goes off sale at 0.
// Run again — nothing changes. Server: docker compose run --rm migrate npx tsx scripts/stock-2026-12.ts [--dry]
// Local: npx tsx --env-file=.env scripts/stock-2026-12.ts [--dry]
import { and, eq } from "drizzle-orm";
import { db, pg } from "@/db";
import * as s from "@/db/schema";
import { availableStems, type TulipType } from "@/lib/calc";
import { currentSeason, stockInput } from "@/services/catalog";
import { COLORS, saveProduct, setStockTotal, type Color } from "@/services/settings";

const DRY = process.argv.includes("--dry");
const NEGOTIABLE_FROM = 30_000;
const DOUBLE_PRICE = 450;
const REASON = "Список сортов от заказчика, минус 15 % (09.12.2026)";

// Her list as sent; the type is the site's (site/content/varieties.ts)
const LIST: [string, Color, TulipType, number][] = [
  ["Body Builder", "red", "classic", 5_100],
  ["First Star", "red", "classic", 12_740],
  ["Hennie van der Most", "red", "classic", 5_600],
  ["Roman Empire", "red", "classic", 2_420],
  ["Strong Love", "red", "classic", 27_200],
  ["Bullit", "purple", "classic", 6_800],
  ["Mosni", "purple", "classic", 500],
  ["Fortress", "purple", "classic", 12_740],
  ["Argos", "purple", "classic", 10_200],
  ["Barre Alta", "pink", "classic", 120],
  ["Columbus", "pink", "double", 6_740],
  ["First Class", "pink", "classic", 5_100],
  ["Gabriella", "pink", "classic", 800],
  ["Light Pink Prince", "pink", "classic", 120],
  ["Mariage", "pink", "double", 1_900],
  ["Memphis", "pink", "classic", 280],
  ["Pink Twist", "pink", "classic", 12_740],
  ["Sissi", "pink", "classic", 1_700],
  ["Tresor", "pink", "classic", 19_540],
  ["Mrs. Medvedeva", "white", "classic", 11_900],
  ["Polar Bear", "white", "classic", 17_680],
  ["Novi Sun", "yellow", "classic", 4_500],
  ["Strong Gold", "yellow", "classic", 17_000],
  ["Delta Storm", "orange", "classic", 6_800],
  ["Icoon", "orange", "double", 2_200],
  ["Avant Garde", "cream", "double", 10_160],
  ["Cheers", "cream", "classic", 7_140],
  ["Fun For Two", "cream", "classic", 8_160],
];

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

  console.log(`terms: договорная от ${season.settings.negotiable_from_stems} → ${NEGOTIABLE_FROM}, пионовидные ${season.settings.double_price_per_stem ?? 0} → ${DOUBLE_PRICE} ₸`);
  if (!DRY)
    await db
      .update(s.seasons)
      .set({ settings: { ...season.settings, negotiable_from_stems: NEGOTIABLE_FROM, double_price_per_stem: DOUBLE_PRICE } })
      .where(eq(s.seasons.id, season.id));

  const want = new Map<string, { color: Color; type: TulipType; stems: number; varieties: string[] }>();
  for (const [name, color, type, stems] of LIST) {
    const w = want.get(`${color}|${type}`) ?? { color, type, stems: 0, varieties: [] };
    w.stems += stems;
    w.varieties.push(name);
    want.set(`${color}|${type}`, w);
  }
  console.log(`list: ${LIST.length} varieties, ${LIST.reduce((a, x) => a + x[3], 0)} stems`);

  const products = await db.select().from(s.products).where(and(eq(s.products.line, "tulpan"), eq(s.products.isActive, true)));
  const totalOf = async (productId: string) => {
    const input = await stockInput(season.id);
    const plan = input.plans.find((p) => p.productId === productId)?.plannedStems ?? 0;
    return plan + input.adjustments.filter((a) => a.productId === productId).reduce((a, x) => a + x.deltaStems, 0);
  };
  const report: { id?: string; row: string[] }[] = [];

  for (const w of want.values()) {
    let p = products.find((x) => x.color === w.color && x.tulipType === w.type);
    // «Фиолетовый классический» keeps its place and its orders, only the word changes
    const name = p?.name.replace(/^Фиолетовый/, "Пурпурный") ?? `${cap(COLORS[w.color])} ${w.type === "classic" ? "классический" : "махровый"}`;
    const varieties = w.varieties.join(", ");
    if (!DRY) {
      const id = must(await saveProduct(p?.id ?? null, { name, tulipType: w.type, color: w.color, varieties, isActive: true, sortOrder: p?.sortOrder ?? 99 }), name).id;
      [p] = await db.select().from(s.products).where(eq(s.products.id, id));
    }
    const packSize = p?.packSize ?? season.settings.pack_size;
    const packs = Math.floor(w.stems / packSize);
    const was = p ? await totalOf(p.id) : 0;
    // setStockTotal takes stems since 12.12.2026
    if (!DRY) must(await setStockTotal(season.id, p!.id, packs * packSize, REASON, owner.id), name);
    report.push({ id: p?.id, row: [name + (p ? "" : " (новый)"), String(w.stems), String(was), String(packs * packSize), varieties] });
  }
  const before = availableStems(await stockInput(season.id));
  for (const p of products.filter((x) => !want.has(`${x.color}|${x.tulipType}`))) {
    const was = await totalOf(p.id);
    // what orders already hold or took stays on the line, so its free stock ends at 0, not below
    const held = Math.ceil(Math.max(0, was - (before.get(p.id) ?? 0)) / p.packSize);
    if (!DRY) {
      must(await setStockTotal(season.id, p.id, held * p.packSize, `${REASON}: сортов в списке нет`, owner.id), p.name);
      must(await saveProduct(p.id, { name: p.name, tulipType: p.tulipType as TulipType, color: p.color as Color, varieties: "", isActive: false, sortOrder: p.sortOrder }), p.name);
    }
    report.push({ id: p.id, row: [p.name, "0", String(was), String(held * p.packSize), `сортов в списке нет: снят с продажи${held ? `, в заказах ${held * p.packSize} шт` : ""}`] });
  }

  const free = availableStems(await stockInput(season.id));
  console.log("\nтовар | по списку шт | было шт | стало шт | свободно | сорта");
  for (const { id, row } of report) {
    const [name, list, was, now, varieties] = row;
    const left = id ? (free.get(id) ?? 0) : Number(now);
    console.log(`${name} | ${list} | ${was} | ${now} | ${DRY ? "—" : left} | ${varieties}`);
    if (!DRY && left < 0) console.log("  ВНИМАНИЕ: брони больше, чем на складе");
  }
}

main()
  .then(() => pg.end())
  .catch(async (e) => {
    console.error(e);
    await pg.end();
    process.exit(1);
  });
