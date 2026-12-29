// order_events → one line of the order journal
import type { Status } from "./calc";
import { dm, dmhm, tenge } from "./format";
import { STATUS_LABEL } from "./status";
import { ORDER_TEMPLATES } from "./templates";

type Ev = { type: string; fromStatus: string | null; toStatus: string | null; payload: Record<string, unknown> };
const st = (s: string | null) => (s ? STATUS_LABEL[s as Status] ?? s : "");
const METHOD: Record<string, string> = { kaspi_invoice: "Kaspi счёт", kaspi_qr: "Kaspi QR", kaspi_transfer: "Kaspi перевод", cash: "наличные", bank_transfer: "безнал по реквизитам", online: "картой онлайн" };
const TEMPLATE: Record<string, string> = { ...ORDER_TEMPLATES, quote: "Расчёт", mail: "письмо-подтверждение" };

export function describeEvent(e: Ev): string {
  const p = e.payload as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  switch (e.type) {
    case "status_change":
      if (p.created) return `Создан: «${st(e.toStatus)}»${p.shortages ? ` — не хватает: ${p.shortages.join("; ")}` : p.threshold ? ` — от ${tenge(p.threshold)} нужна проверка` : ""}`;
      return `${st(e.fromStatus)} → ${st(e.toStatus)}${p.reason ? `: ${p.reason}` : ""}`;
    case "payment": {
      const what =
        p.status === "pending" && p.method === "online"
          ? "Клиент перешёл к оплате" // the link from the site (spec §20); the callback brings «Оплата»
          : ({ paid: "Оплата", pending: "Выставлен счёт", cancelled: "Отменён счёт" }[p.status as string] ?? "Платёж");
      // paidAt: the time the manager typed in the payment window, when the money came (Алиям 17.12.2026)
      return `${what} ${tenge(p.amount)}${p.method ? `, ${METHOD[p.method] ?? p.method}` : ""}${p.invoiceRef ? `, ${p.invoiceRef}` : ""}${p.paidAt ? `, оплачено ${dmhm(new Date(p.paidAt))}` : ""}${p.receipt ? ", с чеком" : ""}`;
    }
    case "edit":
      if (p.agreed) {
        const own = [p.agreed.to.classic && `классические ${tenge(p.agreed.to.classic)}`, p.agreed.to.double && `пионовидные ${tenge(p.agreed.to.double)}`].filter(Boolean);
        return `${own.length ? `Договорная цена за тюльпан: ${own.join(", ")}` : "Договорная цена снята"}; сумма ${tenge(p.totalFrom)} → ${tenge(p.totalTo)}`;
      }
      if (p.repriced) return `Цена пересчитана по сетке на ${dm(p.repriced)}: ${tenge(p.totalFrom)} → ${tenge(p.totalTo)}`;
      if (p.discount) return `Скидка ${tenge(p.discount.to)}${p.reason ? `: ${p.reason}` : ""}`;
      if (p.items) return `Состав: ${p.items.from} → ${p.items.to}; сумма ${tenge(p.totalFrom)} → ${tenge(p.totalTo)}`;
      if (p.substitution)
        return p.substitution.to
          ? `Замена: ${p.substitution.item} → ${p.substitution.to}${p.substitution.note ? ` (${p.substitution.note})` : ""}`
          : `Замена снята: ${p.substitution.item}`;
      if (p.issued) return `Выдано частично: ${p.issued}`;
      if (p.receipt) return `Чек к оплате ${tenge(p.receipt.amount)}: ${p.receipt.name}`;
      if (p.holdUntil) return `Бронь продлена до ${dmhm(new Date(p.holdUntil.to))}`;
      if (p.pct) return `Предоплата ${p.pct.from} % → ${p.pct.to} %, цена пересчитана`;
      return "Изменён";
    case "message_sent":
      if (p.template === "mail") return `Письмо-подтверждение на ${p.to}${p.provider === "fake" ? " (тестовый режим)" : ""}`;
      return `Отправлено в WhatsApp: ${TEMPLATE[p.template] ?? p.template}${p.provider === "fake" ? " (тестовый режим)" : ""}`;
    case "note":
      if (p.payReady) return "Клиент готов внести предоплату: выставьте счёт";
      return p.noShow ? `Не приехал за заказом ${dm(p.noShow)}` : "Заметка";
    case "notification":
      if (p.alert) return p.alert;
      return p.error ? `Не отправилось (${TEMPLATE[p.template] ?? p.template}): ${p.error}` : "Уведомление";
    default:
      return e.type;
  }
}
