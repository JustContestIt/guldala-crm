// One-off, 12.12.2026 (Nikita: «рассортировать цветы, как Алиям просила»): every variety of Алиям's list of 09.12.2026
// becomes its own product with its own stock, in stems as she sent them (the 15 % loss already off).
// A product holding one variety of the list keeps its orders and gets the variety's name and number; a product holding
// several (a color line) goes off sale with only what its orders hold or took, so its free stock ends at 0.
// Run again — nothing changes. Server: docker compose run --rm migrate npx tsx scripts/stock-by-variety-2026-12.ts [--dry]
// Local: npx tsx --env-file=.env scripts/stock-by-variety-2026-12.ts [--dry]
import { and, eq } from "drizzle-orm";
import { db, pg } from "@/db";
import * as s from "@/db/schema";
import { availableStems, type TulipType } from "@/lib/calc";
import { currentSeason, stockInput } from "@/services/catalog";
import { COLORS, saveProduct, setStockTotal, type Color } from "@/services/settings";

const DRY = process.argv.includes("--dry");
const REASON = "Склад по сортам, список заказчика от 09.12.2026";

// Her list in her order (colors and varieties); names as the site spells them (site/content/varieties.ts)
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
const namesOf = (p: { varieties: string | null }) => (p.varieties ?? "").split(",").map((x) => x.trim()).filter(Boolean);

async function main() {
  const season = await currentSeason();
  if (!season || season.status !== "open") throw new Error("no open season");
  const [owner] = await db.select().from(s.users).where(eq(s.users.role, "owner")).limit(1);
  if (!owner) throw new Error("no owner user");
  console.log(`season «${season.name}»${DRY ? " — DRY RUN, nothing is written" : ""}`);
  console.log(`list: ${LIST.length} varieties, ${LIST.reduce((a, x) => a + x[3], 0)} stems`);

  const all = await db.select().from(s.products).where(eq(s.products.line, "tulpan"));
  const input = await stockInput(season.id);
  const free = availableStems(input);
  const totalOf = (id: string) =>
    (input.plans.find((p) => p.productId === id)?.plannedStems ?? 0) +
    input.adjustments.filter((a) => a.productId === id).reduce((a, x) => a + x.deltaStems, 0);
  const report: { id?: string; row: string[] }[] = [];
  const used = new Set<string>();

  for (const [i, [variety, color, type, stems]] of LIST.entries()) {
    // its product: one holding this variety alone (a color line with one variety, or one the client made)
    const p = all.find((x) => x.color === color && x.tulipType === type && namesOf(x).length === 1 && namesOf(x)[0] === variety && !used.has(x.id));
    if (p) used.add(p.id);
    const name = `${cap(COLORS[color])} ${type === "classic" ? "классический" : "махровый"} ${variety}`;
    let id = p?.id;
    if (!DRY) {
      id = must(await saveProduct(p?.id ?? null, { name, tulipType: type, color, varieties: variety, isActive: true, sortOrder: i + 1 }), name).id;
      must(await setStockTotal(season.id, id, stems, REASON, owner.id), name);
    }
    report.push({ id, row: [name + (p ? (p.name === name ? "" : ` (был «${p.name}»)`) : " (новый)"), String(stems), p ? String(totalOf(p.id)) : "0", String(stems)] });
  }

  // color lines (several varieties) and anything else still on sale: off sale, keeping only what their orders hold or took
  for (const p of all.filter((x) => !used.has(x.id) && (x.isActive || namesOf(x).length))) {
    const was = totalOf(p.id);
    const held = Math.max(0, was - (free.get(p.id) ?? 0));
    if (!DRY) {
      must(await setStockTotal(season.id, p.id, held, `${REASON}: сорта теперь отдельными товарами`, owner.id), p.name);
      must(await saveProduct(p.id, { name: p.name, tulipType: p.tulipType as TulipType, color: p.color as Color, varieties: "", isActive: false, sortOrder: p.sortOrder }), p.name);
    }
    report.push({ id: p.id, row: [`${p.name}: снят с продажи (было «${p.varieties ?? ""}»)`, "—", String(was), String(held)] });
  }

  const after = availableStems(await stockInput(season.id));
  console.log("\nтовар | по списку шт | было шт | стало шт | свободно");
  for (const { id, row } of report) {
    const left = DRY ? "—" : String(after.get(id!) ?? 0);
    console.log(`${row.join(" | ")} | ${left}`);
    if (!DRY && Number(left) < 0) console.log("  ВНИМАНИЕ: брони больше, чем на складе");
  }
  const onSale = await db.select().from(s.products).where(and(eq(s.products.line, "tulpan"), eq(s.products.isActive, true)));
  console.log(`\nв продаже: ${onSale.length} товаров`);
}

main()
  .then(() => pg.end())
  .catch(async (e) => {
    console.error(e);
    await pg.end();
    process.exit(1);
  });
