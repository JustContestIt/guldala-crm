import { describe, expect, it } from "vitest";
import type { Status } from "./calc";
import { COL_LABEL, groupBoard, paidLine, payReady, type WaitRow } from "./board";

describe("groupBoard: the funnel of 16.12.2026", () => {
  const rows = (
    [
      ["confirmed", 0],
      ["new", 0],
      ["expired", 0],
      ["confirmed", 0],
      ["issued", 100],
      ["cancelled", 0],
      ["prepaid", 40],
      ["prepaid", 100], // nothing left to pay
      ["ready", 100],
    ] as [Status, number][]
  ).map(([status, paid], i) => ({ status, total: 100, paid, i }));

  it("one column a step, «Полностью оплачен» between «Предоплачен» and «Готов к выдаче», closed ones hidden", () => {
    const cols = groupBoard(rows, false);
    expect(cols.map((c) => COL_LABEL[c.col])).toEqual(["Заказ оформлен", "Бронь", "Предоплачен", "Полностью оплачен", "Готов к выдаче", "Выдан"]);
    expect(cols.map((c) => c.rows.map((r) => r.i))).toEqual([[1], [0, 3], [6], [7], [8], [4]]);
  });

  it("«Отменён» holds the cancelled and the lapsed holds, on request", () => {
    const cols = groupBoard(rows, true);
    expect(cols.at(-1)).toMatchObject({ col: "cancelled", rows: [{ i: 2 }, { i: 5 }] });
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
