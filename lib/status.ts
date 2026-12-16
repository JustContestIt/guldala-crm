// Order status machine of spec §7. Services check every transition here before writing it.
import type { Status } from "./calc";

const NEXT: Record<Status, Status[]> = {
  new: ["confirmed", "cancelled"],
  confirmed: ["prepaid", "expired", "cancelled"],
  prepaid: ["ready", "issued", "cancelled"],
  ready: ["issued", "cancelled"],
  issued: [],
  expired: ["confirmed"],
  cancelled: [],
};

export const canMove = (from: Status, to: Status) => NEXT[from].includes(to);

export const STATUS_LABEL: Record<Status, string> = {
  new: "Заказ оформлен", // «Новый» is the inquiry without an order now (Алиям 16.12.2026)
  confirmed: "Бронь",
  prepaid: "Предоплачен",
  ready: "Готов к выдаче",
  issued: "Выдан",
  expired: "Бронь истекла",
  cancelled: "Отменён",
};

// Under each board column: why a card is here and what to do with it (Nikita 09.11.2026: «не понятно, что куда класть и почему»)
export const STATUS_HINT: Record<Status, string> = {
  new: "Заказ с сайта или от бота. Товар ещё не отложен: проверьте наличие, согласуйте с клиентом и подтвердите.",
  confirmed: "Товар отложен. Выставьте счёт Kaspi на предоплату; деньги пришли — «Оплачено». Не оплатят в срок — бронь снимется сама.",
  prepaid: "Предоплата получена или заказ без предоплаты. Соберите заказ к дню выдачи; остаток — до срока второй оплаты из настроек сезона, иначе при выдаче.",
  ready: "Заказ собран и ждёт клиента. Забрал — «Выдать», остаток берём при выдаче.",
  issued: "Клиент забрал заказ.",
  expired: "Предоплата не пришла в срок, товар вернулся в продажу. Можно возобновить по сегодняшней цене.",
  cancelled: "Отменён, товар вернулся в продажу.",
};

// What a card dropped on this column does (shown on the lit columns during a drag)
export const DROP_LABEL: Partial<Record<Status, string>> = {
  confirmed: "Отпустите — подтвердить бронь",
  prepaid: "Отпустите — предоплата получена",
  ready: "Отпустите — заказ собран",
  issued: "Отпустите — выдать клиенту",
};

export const ACTIVE: Status[] = ["new", "confirmed", "prepaid", "ready"];

// The confirm question for an awaited payment: a Kaspi invoice Tatiana sent, or a card payment the client started on the site (spec §20)
export const invoicePaidQ = (method: string, amount: string) =>
  method === "online" ? `оплата картой ${amount} поступила?` : `счёт Kaspi ${amount} оплачен?`;

// Statuses in which money can still be recorded against the order
export const PAYABLE: Status[] = ["confirmed", "prepaid", "ready", "issued"];
