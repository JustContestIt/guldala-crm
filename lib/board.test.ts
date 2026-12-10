import { describe, expect, it } from "vitest";
import type { Status } from "./calc";
import { groupBoard, paidLine, payReady, type WaitRow } from "./board";

describe("groupBoard", () => {
  const rows = (["confirmed", "new", "expired", "confirmed", "issued", "cancelled", "prepaid"] as Status[]).map((status, i) => ({ status, i }));

  it("puts every status in its own column and hides expired / cancelled", () => {
    const cols = groupBoard(rows, false);
    expect(cols.map((c) => c.status)).toEqual(["new", "confirmed", "prepaid", "ready", "issued"]);
    expect(cols.map((c) => c.rows.map((r) => r.i))).toEqual([[1], [0, 3], [6], [], [4]]);
  });

  it("shows expired and cancelled on request", () => {
    const cols = groupBoard(rows, true);
    expect(cols.slice(5).map((c) => [c.status, c.rows.map((r) => r.i)])).toEqual([
      ["expired", [2]],
      ["cancelled", [5]],
    ]);
    expect(cols.flatMap((c) => c.rows)).toHaveLength(rows.length);
  });
});

describe("the money and the «готов оплатить» mark of a card (10.12.2026)", () => {
  const row: WaitRow = { status: "prepaid", total: 24_000, paid: 9_600, prepaymentPct: 40, holdUntil: null, pickupDate: null, pickupTime: null };

  it("says how much is in and how much is left, only once money came", () => {
    expect(paidLine(row)).toMatch(/^оплачено 9\s600\s₸ · осталось 14\s400\s₸$/);
    expect(paidLine({ ...row, paid: 24_000 })).toBe("оплачен полностью");
    expect(paidLine({ ...row, status: "confirmed", paid: 0 })).toBe("");
  });

  it("keeps the mark only while the prepayment is awaited", () => {
    const at = new Date();
    expect([payReady({ status: "new", payReadyAt: at }), payReady({ status: "confirmed", payReadyAt: at })]).toEqual([true, true]);
    expect([payReady({ status: "prepaid", payReadyAt: at }), payReady({ status: "confirmed", payReadyAt: null })]).toEqual([false, false]);
  });
});
