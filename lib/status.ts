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
  ready: "На выдаче", // the client came and has the waybill; nothing is packed ahead (Алиям 17.12.2026)
  issued: "Выдан",
  expired: "Бронь истекла",
  cancelled: "Отменён",
};

// Under each board column: why a card is here and what to do with it (Nikita 09.11.2026: «не понятно, что куда класть и почему»)
export const STATUS_HINT: Record<Status, string> = {
  new: "Заказ с сайта или от бота. Товар ещё не отложен: проверьте наличие, согласуйте с клиентом и подтвердите.",
  confirmed: "Товар отложен. Выставьте счёт Kaspi на предоплату; деньги пришли — «Оплачено». Ничего не внесут в срок — бронь снимется сама, внесут хотя бы часть — останется.",
  prepaid: "Предоплата получена или заказ без предоплаты. Остаток — до срока второй оплаты из настроек сезона, в любом случае до накладной. Получили остаток — «Остаток получен».",
  ready: "Заказ оплачен, клиент получил накладную, склад собирает заказ при нём. Забрал цветы — «Выдать».",
  issued: "Клиент забрал заказ.",
  expired: "Предоплата не пришла в срок, товар вернулся в продажу. Можно возобновить по сегодняшней цене.",
  cancelled: "Отменён, товар вернулся в продажу.",
};

// What a card dropped on this column does (shown on the lit columns during a drag)
export const DROP_LABEL: Partial<Record<Status, string>> = {
  confirmed: "Отпустите — подтвердить бронь",
  prepaid: "Отпустите — предоплата получена",
  ready: "Отпустите — клиент приехал, на выдачу",
  issued: "Отпустите — выдать клиенту",
  cancelled: "Отпустите — отменить заказ",
};

export const ACTIVE: Status[] = ["new", "confirmed", "prepaid", "ready"];

// Statuses in which money can still be recorded against the order
export const PAYABLE: Status[] = ["confirmed", "prepaid", "ready", "issued"];
