import { describe, expect, it } from "vitest";
import {
  availableStems,
  discountAmount,
  findRule,
  gridProblems,
  money,
  negotiable,
  orderProblems,
  prepayDiscountPct,
  prepaymentAmount,
  priceLines,
  shortages,
  storageDays,
  type Rule,
} from "./calc";
import { DEFAULT_SETTINGS } from "./settings";

// Tatiana's grid of 27.11.2026 by the order's size, and a second, dearer period to see the dates work
const BANDS = [150, 1_000, 5_000, 10_000];
const PERIODS: [string, string, number[]][] = [
  ["2026-10-20", "2027-01-31", [390, 350, 330, 320]],
  ["2027-02-01", "2027-03-08", [420, 380, 360, 350]],
];
const RULES: Rule[] = PERIODS.flatMap(([dateFrom, dateTo, prices], p) =>
  BANDS.map((minStems, b) => ({ id: `${p}-${b}`, dateFrom, dateTo, minStems, pricePerStem: prices[b] })),
);

describe("findRule", () => {
  it("takes the biggest «от, шт» the order reaches, both ends of a period inclusive", () => {
    expect(findRule(RULES, "2026-11-15", 150)?.pricePerStem).toBe(390);
    expect(findRule(RULES, "2026-11-15", 990)?.pricePerStem).toBe(390);
    expect(findRule(RULES, "2026-11-15", 1_000)?.pricePerStem).toBe(350);
    expect(findRule(RULES, "2026-11-15", 9_990)?.pricePerStem).toBe(330);
    expect(findRule(RULES, "2027-01-31", 60_000)?.pricePerStem).toBe(320);
    expect(findRule(RULES, "2027-02-01", 1_020)?.pricePerStem).toBe(380);
    expect(findRule(RULES, "2027-03-08", 150)?.pricePerStem).toBe(420);
  });

  it("prices an order below the smallest band by it; null outside the periods", () => {
    expect(findRule(RULES, "2026-11-15", 120)?.pricePerStem).toBe(390);
    expect(findRule(RULES, "2026-10-19", 150)).toBeNull();
    expect(findRule(RULES, "2027-03-09", 150)).toBeNull();
  });
});

describe("prepaymentAmount", () => {
  it("rounds up to a whole tenge", () => {
    expect(prepaymentAmount(24_000, 40)).toBe(9_600);
    expect(prepaymentAmount(1_001, 40)).toBe(401); // 400.4
    expect(prepaymentAmount(999, 70)).toBe(700); // 699.3
    expect(prepaymentAmount(5_000, 100)).toBe(5_000);
  });
});

describe("storageDays", () => {
  it("counts days from the order day to pickup, none without a date", () => {
    expect(storageDays("2027-03-03", "2027-03-06")).toBe(3);
    expect(storageDays("2026-10-24", "2027-03-06")).toBe(133);
    expect(storageDays("2027-03-06", "2027-03-06")).toBe(0);
    expect(storageDays("2027-03-07", "2027-03-06")).toBe(0);
    expect(storageDays("2027-03-03", null)).toBe(0);
  });
});

describe("discountAmount", () => {
  it("rounds down to a whole tenge", () => {
    expect(discountAmount(24_000, 5)).toBe(1_200);
    expect(discountAmount(1_001, 10)).toBe(100); // 100.1
    expect(discountAmount(999, 5)).toBe(49); // 49.95
  });
});

describe("gridProblems", () => {
  const row = (o: Partial<Rule>) => ({ ...RULES[0], ...o });

  it("accepts the test grid", () => {
    expect(gridProblems(RULES)).toEqual([]);
  });

  it("finds one «от, шт» twice in a period and periods that overlap", () => {
    expect(gridProblems([row({}), row({ pricePerStem: 400 })])[0]).toContain("Строки 1 и 2");
    expect(gridProblems([row({}), row({ dateFrom: "2027-01-31", dateTo: "2027-02-05", minStems: 1_000 })])[0]).toContain("периоды накладываются");
  });

  it("rejects reversed periods, non-positive bands and prices", () => {
    expect(gridProblems([row({ dateFrom: "2027-01-01", dateTo: "2026-12-01" })])[0]).toContain("Строка 1");
    expect(gridProblems([row({ minStems: 0 })])).toHaveLength(1);
    expect(gridProblems([row({ pricePerStem: 0 })])).toHaveLength(1);
  });
});

describe("availableStems", () => {
  const plans = [
    { productId: "red", plannedStems: 3000 },
    { productId: "pink", plannedStems: 900 },
  ];
  const item = (productId: string, status: Parameters<typeof availableStems>[0]["items"][0]["status"], qtyStems: number, o = {}) => ({
    productId,
    substituteProductId: null,
    qtyStems,
    issuedStems: 0,
    status,
    ...o,
  });

  it("subtracts reserves of confirmed, prepaid and ready only", () => {
    const m = availableStems({
      plans,
      adjustments: [],
      items: [
        item("red", "confirmed", 120),
        item("red", "prepaid", 300),
        item("red", "ready", 30),
        item("red", "new", 600),
        item("red", "expired", 600),
        item("red", "cancelled", 600),
      ],
    });
    expect(m.get("red")).toBe(3000 - 450);
  });

  it("subtracts issued stems of issued orders, not the ordered quantity", () => {
    const m = availableStems({ plans, adjustments: [], items: [item("red", "issued", 300, { issuedStems: 270 })] });
    expect(m.get("red")).toBe(2730);
  });

  it("a cancelled order gives back only what was not handed out yet", () => {
    const m = availableStems({ plans, adjustments: [], items: [item("red", "cancelled", 300, { issuedStems: 90 })] });
    expect(m.get("red")).toBe(2910);
  });

  it("counts a substituted line against the substitute", () => {
    const m = availableStems({ plans, adjustments: [], items: [item("red", "confirmed", 300, { substituteProductId: "pink" })] });
    expect(m.get("red")).toBe(3000);
    expect(m.get("pink")).toBe(600);
  });

  it("adds adjustments to the plan", () => {
    const m = availableStems({
      plans,
      adjustments: [
        { productId: "red", deltaStems: -150 },
        { productId: "red", deltaStems: 30 },
      ],
      items: [],
    });
    expect(m.get("red")).toBe(2880);
  });
});

describe("priceLines", () => {
  const red = (qtyPacks: number) => ({ productId: "red", tulipType: "classic" as const, qtyPacks, packSize: 30 });
  const dbl = (qtyPacks: number) => ({ productId: "pink", tulipType: "double" as const, qtyPacks, packSize: 30 });

  it("prices classic and double alike, by the band of the whole order", () => {
    const small = priceLines([red(4), dbl(2)], RULES, "2026-12-20");
    expect(small.lines.map((l) => l.lineTotal)).toEqual([46_800, 23_400]); // 180 stems → 390
    expect(small.subtotal).toBe(70_200);
    expect(small.validUntil).toBe("2027-01-31");
    expect(small.missing).toBe(false);
    const big = priceLines([red(20), dbl(14)], RULES, "2026-12-20"); // 600 + 420 = 1 020 stems → 350
    expect(big.lines.map((l) => l.unitPrice)).toEqual([350, 350]);
  });

  it("prices added lines by the band of the order they join", () => {
    expect(priceLines([red(1)], RULES, "2026-12-20", { orderStems: 5_010 }).lines[0]).toMatchObject({ unitPrice: 330, lineTotal: 9_900 });
  });

  it("a double costs the season's fixed price, a classic the band of classic + double together (Алиям 09.12.2026)", () => {
    const r = priceLines([red(24), dbl(10)], RULES, "2026-12-20", { doublePrice: 450 }); // 720 + 300 = 1 020 stems → 350
    expect(r.lines.map((l) => l.unitPrice)).toEqual([350, 450]);
    expect(r.subtotal).toBe(720 * 350 + 300 * 450);
    const off = priceLines([red(24), dbl(10)], RULES, "2026-12-20", { doublePrice: 450, offPct: 10 });
    expect(off.lines.map((l) => l.unitPrice)).toEqual([315, 405]);
    expect(off.saved).toBe(720 * 35 + 300 * 45);
    expect(priceLines([dbl(5)], RULES, "2026-12-20", { doublePrice: 450 }).subtotal).toBe(150 * 450); // doubles alone
  });

  it("reports a day with no price", () => {
    const r = priceLines([red(5)], RULES, "2027-04-01");
    expect(r.lines).toEqual([]);
    expect(r.missing).toBe(true);
  });
});

describe("negotiable", () => {
  it("from negotiable_from_stems on, 0 = never, a season without the key takes 50 000", () => {
    expect(negotiable(DEFAULT_SETTINGS, 49_980)).toBe(false);
    expect(negotiable(DEFAULT_SETTINGS, 50_010)).toBe(true);
    expect(negotiable({ ...DEFAULT_SETTINGS, negotiable_from_stems: 0 }, 90_000)).toBe(false);
    const old: Partial<typeof DEFAULT_SETTINGS> = { ...DEFAULT_SETTINGS };
    delete old.negotiable_from_stems;
    expect(negotiable(old as typeof DEFAULT_SETTINGS, 50_000)).toBe(true);
  });
});

describe("the 100 % prepayment discount (review 12.11.2026, Ц2)", () => {
  const s = { ...DEFAULT_SETTINGS, full_prepay_discount_pct: 10 }; // 10 % off, at least 30 days before pickup (off by default since 03.12.2026)
  it("only 100 %, only 30 days or more before pickup, only with a date", () => {
    expect(prepayDiscountPct(s, 100, "2027-02-06", "2027-03-08")).toBe(10); // 30 days
    expect(prepayDiscountPct(s, 100, "2027-02-07", "2027-03-08")).toBe(0); // 29
    expect(prepayDiscountPct(s, 80, "2026-11-12", "2027-03-08")).toBe(0);
    expect(prepayDiscountPct(s, 100, "2026-11-12", null)).toBe(0);
    expect(prepayDiscountPct({ ...s, full_prepay_discount_pct: 0 }, 100, "2026-11-12", "2027-03-08")).toBe(0);
    // a season saved before 12.11 has no such keys: the defaults apply, and the default is no discount (client sheet 03.12.2026)
    const old: Partial<typeof s> = { ...s };
    delete old.full_prepay_discount_pct;
    delete old.full_prepay_min_days;
    expect(prepayDiscountPct(old as typeof s, 100, "2026-11-12", "2027-03-08")).toBe(0);
  });

  it("priceLines takes it off every stem and reports what it saved", () => {
    const r = priceLines([{ productId: "red", tulipType: "classic", qtyPacks: 5, packSize: 30 }], RULES, "2026-12-20", { offPct: 10 });
    expect(r.lines[0]).toMatchObject({ unitPrice: 351, lineTotal: 52_650 });
    expect(r.saved).toBe(5_850);
  });
});

describe("orderProblems", () => {
  const base = {
    lines: [{ productId: "red", tulipType: "classic" as const, qtyPacks: 4, packSize: 30, name: "Красный классический" }],
    settings: { ...DEFAULT_SETTINGS, min_order_stems: 120, peak_hours_from: "2027-03-05" },
    pct: 40,
    pickupDate: "2027-03-06",
    pickupTime: "20:00",
    pickupFrom: "2027-03-01",
    pickupTo: "2027-03-08",
  };

  it("accepts a valid order", () => {
    expect(orderProblems(base)).toEqual([]);
  });

  it("checks the minimum in total or per color", () => {
    const lines = [
      { ...base.lines[0], qtyPacks: 2 },
      { ...base.lines[0], productId: "pink", qtyPacks: 2, name: "Розовый" },
    ];
    expect(orderProblems({ ...base, lines })).toEqual([]);
    expect(orderProblems({ ...base, lines: [lines[0]] })[0]).toContain("120 шт, сейчас 60");
    expect(orderProblems({ ...base, lines, settings: { ...base.settings, min_order_scope: "per_color" } })).toHaveLength(2);
  });

  it("checks % step and range", () => {
    expect(orderProblems({ ...base, pct: 50 })).toEqual([]);
    expect(orderProblems({ ...base, pct: 45 })).toHaveLength(1);
    expect(orderProblems({ ...base, pct: 20 })).toEqual([]); // the site's smallest since 17.12.2026
    expect(orderProblems({ ...base, pct: 10 })).toHaveLength(1);
    expect(orderProblems({ ...base, pct: 110 })).toHaveLength(1);
  });

  it("checks the pickup window and the hours of that day", () => {
    expect(orderProblems({ ...base, pickupDate: "2027-03-09" })).toHaveLength(1);
    expect(orderProblems({ ...base, pickupDate: "2027-03-02" })[0]).toBe("Время выдачи — 08:00–18:00");
    expect(orderProblems({ ...base, pickupDate: null, pickupTime: null })).toEqual([]);
  });

  it("rejects fractional and zero packs", () => {
    expect(orderProblems({ ...base, lines: [{ ...base.lines[0], qtyPacks: 4.5 }] })).toContain("Количество — целое число пачек, от 1");
    expect(orderProblems({ ...base, lines: [] })).toContain("Добавьте хотя бы одну строку");
  });
});

describe("shortages", () => {
  it("sums lines of one product and speaks in packs", () => {
    const lines = [
      { productId: "red", name: "Красный классический", qtyStems: 150, packSize: 30 },
      { productId: "red", name: "Красный классический", qtyStems: 150, packSize: 30 },
    ];
    expect(shortages(lines, new Map([["red", 210]]))).toEqual(["Красный классический — свободно 7 пач., запрошено 10"]);
    expect(shortages(lines, new Map([["red", 300]]))).toEqual([]);
  });
});

describe("money", () => {
  it("counts only paid payments and subtracts refunds", () => {
    const m = money(10_000, 40, [
      { kind: "prepayment", status: "paid", amount: 3_000 },
      { kind: "prepayment", status: "pending", amount: 1_000 },
      { kind: "balance", status: "cancelled", amount: 5_000 },
    ]);
    expect(m).toMatchObject({ paid: 3_000, prepayment: 4_000, prepaymentDue: 1_000, balance: 7_000, prepaid: false });
    const m2 = money(10_000, 40, [
      { kind: "prepayment", status: "paid", amount: 10_000 },
      { kind: "refund", status: "paid", amount: 1_000 },
    ]);
    expect(m2).toMatchObject({ paid: 9_000, prepaid: true, paidInFull: false, balance: 1_000 });
  });
});
