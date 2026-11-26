import { describe, expect, it } from "vitest";
import { cellName, fromForm, toMatrix, type GridRule } from "./grid";

const rule = (o: Partial<GridRule>): GridRule => ({ dateFrom: "2026-10-20", dateTo: "2027-01-31", minStems: 150, pricePerStem: 390, ...o });

const form = (fields: [string, string][]) => {
  const fd = new FormData();
  for (const [k, v] of fields) fd.append(k, v);
  return fd;
};

describe("price grid matrix", () => {
  it("round-trips rules through the matrix form", () => {
    const rules = [
      rule({}),
      rule({ minStems: 1_000, pricePerStem: 350 }),
      rule({ dateFrom: "2027-02-01", dateTo: "2027-03-08", pricePerStem: 420 }),
    ];
    const m = toMatrix(rules);
    expect(m.periods).toEqual([
      { from: "2026-10-20", to: "2027-01-31" },
      { from: "2027-02-01", to: "2027-03-08" },
    ]);
    expect(m.bands).toEqual([150, 1_000]);
    const fields: [string, string][] = [
      ...m.bands.map((b): [string, string] => ["bmin", String(b)]),
      ...m.periods.flatMap((p): [string, string][] => [
        ["pfrom", p.from],
        ["pto", p.to],
      ]),
      ...[...m.cells].map(([k, v]): [string, string] => [k, String(v)]),
    ];
    const r = fromForm(form(fields));
    expect("rows" in r && r.rows).toEqual(expect.arrayContaining(rules));
    expect("rows" in r && r.rows.length).toBe(3);
  });

  it("skips blank and deleted bands and periods, reads «10 000», rejects bad cells", () => {
    const base: [string, string][] = [
      ["bmin", "150"],
      ["bmin", "10 000"],
      ["bmin", ""],
      ["delb", "1"],
      ["pfrom", "2026-10-20"],
      ["pto", "2027-01-31"],
      ["pfrom", "2027-02-01"],
      ["pto", "2027-03-08"],
      ["delp", "1"],
      [cellName(0, 0), "390"],
      [cellName(0, 1), "320"],
      [cellName(1, 0), "420"],
    ];
    expect(fromForm(form(base))).toEqual({ rows: [rule({})] });
    expect(fromForm(form([["bmin", "10 000"], ["pfrom", "2026-10-20"], ["pto", "2027-01-31"], [cellName(0, 0), "320"]]))).toEqual({
      rows: [rule({ minStems: 10_000, pricePerStem: 320 })],
    });
    expect(fromForm(form([...base, ["bmin", "5000"], [cellName(0, 3), "abc"]]))).toHaveProperty("error");
    expect(fromForm(form([["bmin", "0"]]))).toHaveProperty("error");
    expect(fromForm(form([["bmin", "150"], ["pfrom", "2026-10-20"], ["pto", ""]]))).toHaveProperty("error");
  });
});
