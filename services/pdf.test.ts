import { describe, expect, it } from "vitest";
import { splitLabel, waybillPdf } from "./pdf";

describe("накладная", () => {
  it("splits the shelf number off the label, and draws a PDF: two copies, a page each", async () => {
    expect(splitLabel("09 Strong Love")).toEqual({ no: "09", name: "Strong Love" });
    expect(splitLabel("Красный классический")).toEqual({ no: "", name: "Красный классический" });
    const pdf = await waybillPdf({
      number: "4829-1573",
      date: "15.12.2026",
      from: "Guldala Tulpan",
      to: "Цветы на Абая, Айгуль, +7 777 000 00 01",
      pickup: "06.03.2027 10:30, самовывоз",
      bouquets: null,
      bouquetPrice: null,
      lines: [{ label: "09 Strong Love", packs: 5, per: 20, stems: 100, price: 300, sum: 30_000 }],
      discount: 0,
      storageFee: 0,
      total: 30_000,
      pct: 40,
      prepayment: 12_000,
      payments: [{ at: "15.12.2026 14:30", method: "Kaspi", amount: 12_000 }],
      paid: 12_000,
      balance: 18_000,
    });
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.toString("latin1").match(/\/Type \/Page\b(?!s)/g)).toHaveLength(2); // the storekeeper's and the client's
  });
});
