// Orders board of spec §5.4: the «что ждём» line of a card; the money in and left is its own line (paidLine, 10.12.2026)
import { prepaymentAmount, type Status } from "./calc";
import { almatyDay, dm, dmhm, hhmm, hm, tenge } from "./format";
import { STATUS_HINT, STATUS_LABEL } from "./status";

export type WaitRow = {
  status: Status;
  total: number;
  paid: number;
  prepaymentPct: number;
  holdUntil: Date | null;
  pickupDate: string | null;
  pickupTime: string | null;
  issuedAt?: Date | null;
};

// «Клиент готов оплатить: выставьте счёт» (10.12.2026): the client said so to the bot and no invoice or payment has answered it yet
export const payReady = (r: { status: Status; payReadyAt: Date | null }) => !!r.payReadyAt && (r.status === "new" || r.status === "confirmed");

export const balanceOf = (r: WaitRow) => Math.max(0, r.total - r.paid);
// When a booking lapses by itself; one with money on it doesn't (Nikita 30.12.2026)
export const holdEnd = (r: Pick<WaitRow, "status" | "paid" | "holdUntil">) => (r.status === "confirmed" && r.paid <= 0 ? r.holdUntil : null);
export const dueOf = (r: WaitRow) => Math.max(0, prepaymentAmount(r.total, r.prepaymentPct) - r.paid);
// An issued order shows the moment it was handed out, not the planned pickup (Nikita 17.12.2026)
type When = Pick<WaitRow, "pickupDate" | "pickupTime" | "issuedAt">;
export const whenOf = (r: When) => (r.issuedAt ? { day: almatyDay(r.issuedAt), time: hm(r.issuedAt) } : { day: r.pickupDate, time: r.pickupTime });
export const pickupOf = (r: When) => {
  const w = whenOf(r);
  return w.day ? `${dm(w.day)}${w.time ? ` ${hhmm(w.time)}` : ""}` : null;
};

export function waiting(r: WaitRow) {
  const pickup = pickupOf(r);
  switch (r.status) {
    case "new":
      return "ждём подтверждения";
    case "confirmed":
      return r.paid > 0 ? `до предоплаты ещё ${tenge(dueOf(r))}, бронь не снимется` : `предоплата ${tenge(dueOf(r))} до ${r.holdUntil ? dmhm(r.holdUntil) : "—"}`;
    case "prepaid":
    case "ready":
      return pickup ? `выдача ${pickup}` : "дата выдачи не задана";
    case "issued":
      return r.issuedAt ? `выдан ${dmhm(r.issuedAt)}` : "выдан";
    case "expired":
      return "бронь истекла: возобновить или забыть";
    case "cancelled":
      return "";
  }
}

// How much the client has paid and how much is left, on every card with money in it (10.12.2026)
export const paidLine = (r: WaitRow) => (r.paid <= 0 ? "" : balanceOf(r) > 0 ? `оплачено ${tenge(r.paid)} · осталось ${tenge(balanceOf(r))}` : "оплачен полностью");

// "2 дн 5 ч" / "40 мин" until the hold runs out
export function left(until: Date) {
  const min = Math.round((until.getTime() - Date.now()) / 60_000);
  if (min <= 0) return "истекает";
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  return d ? `${d} дн ${h} ч` : h ? `${h} ч ${min % 60} мин` : `${min} мин`;
}


// The funnel of Алиям 16.12.2026: «Новый» (wrote, no order: clients, not orders, put by the page in front) → «Заказ оформлен» →
// «Бронь» → «Предоплачен» → «Полностью оплачен» → «На выдаче» → «Выдан» → «Отменён». «Полностью оплачен» is no status of
// its own: a prepaid order with nothing left to pay. «Отменён» also holds the lapsed holds (status expired, still resumable)
export type Col = Status | "paid";
export const COL_LABEL: Record<Col, string> = { ...STATUS_LABEL, paid: "Полностью оплачен" };
export const COL_HINT: Record<Col, string> = {
  ...STATUS_HINT,
  prepaid: "Предоплата получена или заказ без предоплаты. Ждём остаток: до срока второй оплаты из настроек сезона, в любом случае до накладной. Пришли деньги — «Остаток получен».",
  paid: "Оплачен на 100 %. Клиент приехал — «На выдачу» и накладная. В «На выдаче» попадает только отсюда.",
  cancelled: "Клиент отказался или не внёс предоплату в срок, товар вернулся в продажу. Истёкшую бронь можно возобновить по сегодняшней цене.",
};
export const colOf = (r: Pick<WaitRow, "status" | "total" | "paid">): Col =>
  r.status === "expired" ? "cancelled" : r.status === "prepaid" && r.paid >= r.total ? "paid" : r.status;

// One column per step, rows keep the order they came in (next deadline first); «Отменён» always last (Алиям 17.12.2026).
// «Выдан» and «Отменён» only grow (hundreds of clients by March 8): the board shows their newest CLOSED_SHOWN, `all` has every
// card for the header and Excel; the rest are found by search
export const CLOSED_SHOWN = 30;
export const groupBoard = <R extends Pick<WaitRow, "status" | "total" | "paid"> & { updatedAt: Date }>(rows: R[]) =>
  (["new", "confirmed", "prepaid", "paid", "ready", "issued", "cancelled"] as Col[]).map((col) => {
    const all = rows.filter((r) => colOf(r) === col);
    const closed = col === "issued" || col === "cancelled";
    return { col, all, rows: closed ? [...all].sort((a, b) => +b.updatedAt - +a.updatedAt).slice(0, CLOSED_SHOWN) : all };
  });
