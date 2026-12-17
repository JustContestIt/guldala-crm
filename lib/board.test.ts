import { describe, expect, it } from "vitest";
import type { Status } from "./calc";
import { CLOSED_SHOWN, COL_LABEL, groupBoard, paidLine, payReady, pickupOf, waiting, type WaitRow } from "./board";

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
  ).map(([status, paid], i) => ({ status, total: 100, paid, i, updatedAt: new Date(2026, 11, 1, 0, i) }));

  it("one column a step, «Полностью оплачен» between «Предоплачен» and «На выдаче», «Отменён» after «Выдан»", () => {
    const cols = groupBoard(rows);
    expect(cols.map((c) => COL_LABEL[c.col])).toEqual(["Заказ оформлен", "Бронь", "Предоплачен", "Полностью оплачен", "На выдаче", "Выдан", "Отменён"]);
    expect(cols.map((c) => c.rows.map((r) => r.i))).toEqual([[1], [0, 3], [6], [7], [8], [4], [5, 2]]); // closed ones: newest first
  });

  it("«Отменён» holds the cancelled and the lapsed holds", () => {
    const cols = groupBoard(rows);
    expect(cols.at(-1)).toMatchObject({ col: "cancelled", rows: [{ i: 5 }, { i: 2 }] });
    expect(cols.flatMap((c) => c.rows)).toHaveLength(rows.length);
  });

  it("«Выдан» and «Отменён» show their newest 30 of hundreds, the header counts them all", () => {
    const many = Array.from({ length: 400 }, (_, i) => ({ status: (i % 2 ? "issued" : "cancelled") as Status, total: 100, paid: 0, i, updatedAt: new Date(2027, 2, 1, 0, i) }));
    const active = { status: "confirmed" as Status, total: 100, paid: 0, i: -1, updatedAt: new Date(2026, 0, 1) };
    const cols = groupBoard([...many, ...Array(50).fill(active)]);
    const issued = cols.find((c) => c.col === "issued")!;
    expect([issued.all.length, issued.rows.length, issued.rows[0].i]).toEqual([200, CLOSED_SHOWN, 399]);
    expect(cols.find((c) => c.col === "confirmed")!.rows).toHaveLength(50); // the working ones are never cut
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

describe("an issued order shows when it was handed out, not the planned day (Nikita 17.12.2026)", () => {
  const row: WaitRow = { status: "issued", total: 78_000, paid: 78_000, prepaymentPct: 0, holdUntil: null, pickupDate: "2027-02-27", pickupTime: "10:00:00" };

  it("takes the issue moment in Almaty over the pickup date", () => {
    const issuedAt = new Date("2026-12-17T09:30:00Z"); // 14:30 in Almaty
    expect(pickupOf({ ...row, issuedAt })).toBe("17.12 14:30");
    expect(waiting({ ...row, issuedAt })).toBe("выдан 17.12 14:30");
    expect(pickupOf(row)).toBe("27.02 10:00");
  });
});
