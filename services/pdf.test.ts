import { describe, expect, it, vi } from "vitest";
import { pdfResponse, splitLabel, waybillPdf } from "./pdf";

describe("накладная", () => {
  it("splits the shelf number off the label, and draws a PDF: two copies, a page each", async () => {
    expect(splitLabel("09 Strong Love")).toEqual({ no: "09", name: "Strong Love" });
    expect(splitLabel("Красный классический")).toEqual({ no: "", name: "Красный классический" });
    const order = {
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
      printed: "15.12.2026 14:31",
      comment: "Забирает водитель",
    };
    const pages = (b: Buffer) => b.toString("latin1").match(/\/Type \/Page\b(?!s)/g)?.length;
    const pdf = await waybillPdf(order);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pages(pdf)).toBe(2); // the storekeeper's and the client's
    // a long order breaks between the rows, once per copy (17 varieties made 10 pages, 28 made 60 — 29.12.2026)
    for (const n of [17, 28]) expect(pages(await waybillPdf({ ...order, lines: Array(n).fill(order.lines[0]) }))).toBe(4);
  });
});

// Android Chrome shows the first PDF it saw under a name again and again (work phone, 30.12.2026)
it("every PDF opened in the browser has a name of its own and isn't stored", () => {
  vi.useFakeTimers({ now: new Date("2026-12-30T10:07:05Z") });
  const name = () => pdfResponse(Buffer.from("%PDF"), "nakladnaya-8642-1917").headers.get("content-disposition");
  const first = name();
  expect(first).toBe('inline; filename="nakladnaya-8642-1917_30-12-2026-15-07-5.pdf"');
  vi.advanceTimersByTime(1000);
  expect(name()).not.toBe(first);
  expect(pdfResponse(Buffer.from("%PDF"), "x").headers.get("cache-control")).toBe("private, no-store");
  vi.useRealTimers();
});
