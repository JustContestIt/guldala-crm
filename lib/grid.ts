// Price grid as Tatiana thinks of it: periods × «от N шт» in the order → price per flower, one for classic and double
// (27.11.2026). Stored as flat price_rules.
import type { Rule, TulipType } from "./calc";

export const TYPES: TulipType[] = ["classic", "double"];
export type GridRule = Omit<Rule, "id">;
export type Matrix = { periods: { from: string; to: string }[]; bands: number[]; cells: Map<string, number> };

export const cellName = (p: number, b: number) => `cell:${p}:${b}`;

export function toMatrix(rules: GridRule[]): Matrix {
  const periods = [...new Set(rules.map((r) => `${r.dateFrom}|${r.dateTo}`))].sort().map((s) => {
    const [from, to] = s.split("|");
    return { from, to };
  });
  const bands = [...new Set(rules.map((r) => r.minStems))].sort((a, b) => a - b);
  const cells = new Map<string, number>();
  for (const r of rules) {
    const p = periods.findIndex((x) => x.from === r.dateFrom && x.to === r.dateTo);
    cells.set(cellName(p, bands.indexOf(r.minStems)), r.pricePerStem);
  }
  return { periods, bands, cells };
}

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const whole = (s: string) => (/^\d+$/.test(s) ? Number(s) : NaN);

// Form fields: bmin and pfrom/pto lists, cell:<period>:<band>, delb/delp = indexes to drop.
// Blank bands, periods and cells are skipped: a blank cell means «no price» for that combination.
export function fromForm(fd: FormData): { rows: GridRule[] } | { error: string } {
  const list = (k: string) => fd.getAll(k).map((v) => String(v).trim().replace(/\s/g, ""));
  const [bmin, pfrom, pto] = ["bmin", "pfrom", "pto"].map(list);
  const delb = new Set(list("delb"));
  const delp = new Set(list("delp"));

  const bands: { i: number; min: number }[] = [];
  for (let i = 0; i < bmin.length; i++) {
    if (delb.has(String(i)) || !bmin[i]) continue;
    const min = whole(bmin[i]);
    if (!(min > 0)) return { error: `Объём ${bands.length + 1}: «от, шт» — целое число больше нуля` };
    bands.push({ i, min });
  }
  const periods: { j: number; from: string; to: string }[] = [];
  for (let j = 0; j < pfrom.length; j++) {
    if (delp.has(String(j)) || (!pfrom[j] && !pto[j])) continue;
    if (!isDay(pfrom[j]) || !isDay(pto[j])) return { error: `Период ${periods.length + 1}: укажите обе даты` };
    periods.push({ j, from: pfrom[j], to: pto[j] });
  }

  const rows: GridRule[] = [];
  for (const p of periods)
    for (const b of bands) {
      const v = String(fd.get(cellName(p.j, b.i)) ?? "").replace(/\s/g, "");
      if (!v) continue;
      const price = whole(v);
      if (!(price > 0)) return { error: `Цена ${p.from}…${p.to}, от ${b.min} шт: целое число больше нуля` };
      rows.push({ dateFrom: p.from, dateTo: p.to, minStems: b.min, pricePerStem: price });
    }
  return { rows };
}
