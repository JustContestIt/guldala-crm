// WhatsApp texts of spec §13. Drafts until Tatiana approves them; she can edit every text before sending.
import { dmy, dmyhm, hhmm, tenge } from "./format";

export type TLine = { name: string; qtyPacks: number; packSize: number; unitPrice: number; lineTotal: number };

// the greenhouse, as clients read it in every message (2GIS: go.2gis.com/OhBXy)
export const PLACE = "с. Бесагаш, ул. Мамыр, 1";
// Delivery is agreed with the manager each time, no price on the site or in messages (Nikita, 14.12.2026)
export const DELIVERY_NOTE = "обсуждаем отдельно с менеджером";

// WhatsApp formatting: «•» items, *bold* sums and dates, blocks split by an empty line (Nikita 14.12.2026: «не просто кусок текста»)
const line = (l: TLine) => `• ${l.name}: ${l.qtyPacks} пач. × ${l.packSize} шт × ${tenge(l.unitPrice)} = *${tenge(l.lineTotal)}*`;
// corporate bouquets (Nikita 15.12.2026): the lines are one bouquet's varieties, qtyPacks = bouquets, packSize = its flowers of the variety
export const recipe = (lines: TLine[]) => `в каждом ${lines.reduce((a, l) => a + l.packSize, 0)} тюльпанов: ${lines.map((l) => `${l.name} × ${l.packSize}`).join(", ")}`;
const short = (o: OrderView) => (o.bouquets ? `букеты ${o.bouquets.count} шт, ${recipe(o.lines)}` : o.lines.map((l) => `${l.name} ${l.qtyPacks} пач.`).join(", "));
const items = (o: OrderView) =>
  o.bouquets ? [`• Букеты: ${o.bouquets.count} шт × ${tenge(o.bouquets.price)} = *${tenge(o.bouquets.count * o.bouquets.price)}*`, `  ${recipe(o.lines)}`] : o.lines.map(line);

export type OrderView = {
  number: string;
  lines: TLine[];
  discount: number;
  storageDays: number;
  storageFee: number; // the fridge until pickup, already in total
  total: number;
  pct: number;
  prepayment: number; // full prepayment amount
  prepaymentDue: number; // what is still missing of it
  balance: number;
  paid: number;
  invoice: number; // a Kaspi invoice issued and still awaited, 0 if none
  payUrl?: string | null; // the order page with the card button while something is due (spec §20); none = online payment off
  priceDay: string | null; // the grid day the price is by: the lock day or today; null = an agreed price
  prepayOff: number; // % off for a 100 % prepayment well before pickup (review 12.11.2026, Ц2); 0 = none
  phone: string;
  holdUntil: Date | null; // only while the order is a running hold (`confirmed`, nothing paid yet)
  pickupDate: string | null;
  pickupTime: string | null;
  pickupMethod: "self_pickup" | "delivery";
  pickupHours: string;
  balanceDue?: string | null; // YYYY-MM-DD the rest is paid by (call 14.12.2026), none = at pickup
  bouquets?: { count: number; price: number } | null; // corporate bouquets at an agreed price of one; none = packs
};

export const ORDER_TEMPLATES = {
  booking: "Подтверждение",
  payment_reminder: "Напомнить о предоплате",
  balance_reminder: "Напомнить об остатке",
  pickup_reminder: "Накануне выдачи",
  ready: "Заказ собран",
  hold_expired: "Бронь снята",
} as const;
export type OrderTemplate = keyof typeof ORDER_TEMPLATES;

// «вторая часть оплаты вносится до 15 февраля, не позже» (call 14.12.2026), or at pickup when the season names no day
const rest = (o: OrderView) => (o.balanceDue ? `до ${dmy(o.balanceDue)}, не позже` : "при выдаче");
const toPay = (balance: number) => (balance > 0 ? `К доплате ${tenge(balance)}` : "Заказ оплачен полностью");
const byCard = (o: OrderView) => (o.payUrl ? ` Или картой онлайн: ${o.payUrl}` : "");
// The invoice is issued by the manager once the client says they are ready (10.12.2026): the client answers here, the bot marks the order
const Q = "Готовы внести предоплату?";
const HOW = "Напишите сюда, и менеджер выставит счёт Kaspi";
const ASK = `${Q} ${HOW}`;

// A booking with a part of its prepayment in: the flowers stay put aside with no end date (Nikita 30.12.2026)
export const partPaid = (o: Pick<OrderView, "paid" | "prepaymentDue">) => o.paid > 0 && o.prepaymentDue > 0;

export function orderText(key: OrderTemplate, o: OrderView): string {
  const pickup = o.pickupDate ? `${dmy(o.pickupDate)}${o.pickupTime ? ` ${hhmm(o.pickupTime)}` : ""}` : null;
  switch (key) {
    case "booking": {
      // what happened, not a quote (review 09.11.2026, К31): a hold, an awaited invoice, a prepayment taken; `new` is only received
      const part = partPaid(o);
      const booked = o.prepaymentDue === 0 || !!o.holdUntil || part;
      const hold = o.holdUntil ? dmyhm(o.holdUntil) : "—";
      const paid = o.balance > 0 ? null : "Заказ оплачен полностью.";
      const money =
        o.pct === 0
          ? ["Без предоплаты.", paid ?? `Оплата: *${tenge(o.balance)}*, ${rest(o)}`]
          : o.prepaymentDue === 0
            ? [`Предоплата ${o.pct} %: *${tenge(o.paid)}*, получена.`, paid ?? `Остаток: *${tenge(o.balance)}*, ${rest(o)}`]
            : [`Предоплата ${o.pct} %: *${tenge(o.prepayment)}*${part ? `, получено *${tenge(o.paid)}*` : ""}`, `Остаток: *${tenge(o.total - o.prepayment)}*, ${rest(o)}`];
      // the question ends the message in bold: inside the hold paragraph it got lost (Алиям 16.12.2026)
      const next =
        o.prepaymentDue === 0
          ? null
          : o.invoice > 0
            ? `Счёт Kaspi на *${tenge(o.invoice)}* (предоплата ${o.pct} %) выставлен на номер ${o.phone}, ждём оплату. ${part ? "Цветы отложены за вами." : `Бронь до *${hold}*.`}`
            : part
              ? `Цветы отложены за вами. До полной предоплаты осталось *${tenge(o.prepaymentDue)}*: наличными или по счёту Kaspi на номер ${o.phone}.${byCard(o)}\n\n*${Q}* ${HOW}.`
              : o.holdUntil
                ? `Бронь до *${hold}*. Чтобы её закрепить, внесите предоплату ${o.pct} % — *${tenge(o.prepaymentDue)}*: наличными или по счёту Kaspi на номер ${o.phone}.${byCard(o)} Без предоплаты бронь снимется сама.\n\n*${Q}* ${HOW}.`
                : `Проверим наличие и подтвердим бронь.\n\n*${Q}* ${HOW} на номер ${o.phone}.`;
      return [
        booked ? `*Подтверждение заказа ${o.number}*\nGuldala Tulpan${o.priceDay ? `, цены на ${dmy(o.priceDay)}` : ""}` : `*Заказ ${o.number} принят*`,
        [
          ...items(o),
          o.discount > 0 && `• Скидка: −${tenge(o.discount)}`,
          o.storageFee > 0 && `• Холодильник до вывоза, ${o.storageDays} дн.: ${tenge(o.storageFee)}`,
        ]
          .filter(Boolean)
          .join("\n"),
        [`Итого: *${tenge(o.total)}*`, ...money].join("\n"),
        `Получение: ${pickup ? `*${pickup}*` : "дату согласуем"}, ${o.pickupMethod === "delivery" ? `доставка: ${DELIVERY_NOTE}` : `самовывоз: ${PLACE}`}`,
        next,
      ]
        .filter(Boolean)
        .join("\n\n");
    }
    case "payment_reminder": {
      const pay =
        o.invoice > 0
          ? `Счёт Kaspi на ${tenge(o.invoice)} выставлен на номер ${o.phone}: оплатите его в приложении Kaspi.`
          : `Предоплата ${tenge(o.prepaymentDue)} по счёту Kaspi.${byCard(o)} ${ASK}.`;
      if (partPaid(o)) return `Напоминаем по заказу ${o.number}: получили ${tenge(o.paid)}, цветы отложены за вами, до полной предоплаты осталось ${tenge(o.prepaymentDue)}. ${pay}`;
      return `Напоминаем по заказу ${o.number}: бронь держится до ${o.holdUntil ? dmyhm(o.holdUntil) : "—"}. ${pay} После срока цветы вернутся в продажу.`;
    }
    // the rest by the season's day (call 14.12.2026); goes by itself a few days before it (services/confirmations.ts)
    case "balance_reminder": {
      const pay =
        o.invoice > 0
          ? `Счёт Kaspi на ${tenge(o.invoice)} выставлен на номер ${o.phone}: оплатите его в приложении Kaspi.`
          : `Готовы оплатить? Напишите сюда, и менеджер выставит счёт Kaspi.${byCard(o)}`;
      return `Напоминаем по заказу ${o.number}: остаток оплаты *${tenge(o.balance)}*, ${rest(o)}.\n\n${pay}`;
    }
    // the day before pickup, by itself (Nikita 15.12.2026), in blocks like the booking: when and where, what, what to pay
    case "pickup_reminder":
      return [
        `*Завтра выдача заказа ${o.number}*`,
        `Получение: ${pickup ? `*${pickup}*` : "дату согласуем"}, ${o.pickupMethod === "delivery" ? `доставка: ${DELIVERY_NOTE}` : `самовывоз: ${PLACE}`}\nТеплица открыта ${o.pickupHours}`,
        o.bouquets ? `• Букеты: ${o.bouquets.count} шт, ${recipe(o.lines)}` : o.lines.map((l) => `• ${l.name}: ${l.qtyPacks} пач.`).join("\n"),
        o.balance > 0 ? `К доплате: *${tenge(o.balance)}*, наличными или Kaspi.${byCard(o)}` : "Заказ оплачен полностью.",
      ].join("\n\n");
    // by hand from the order card (it went by itself on «На выдаче» 15–17.12.2026), maybe days ahead: so with its day
    case "ready":
      return `Заказ ${o.number} собран и ждёт вас${pickup ? ` ${pickup}` : ""}: ${short(o)}. ${toPay(o.balance)}. Выдача ${o.pickupHours}, ${PLACE}.`;
    // goes by itself after the booking runs out (Nikita 15.12.2026): the client is asked to book again, the bot takes the answer
    case "hold_expired":
      return `Бронь по заказу ${o.number} закончилась: предоплату мы не получили, и цветы вернулись в продажу (${short(o)}).\n\nХотите забронировать снова? Напишите сюда: проверим наличие и оформим заново по сегодняшней цене.`;
  }
}

// season_open: to last season's clients, by hand, one at a time (spec §5.6, §12)
export const seasonOpenText = (year: string, took: string) =>
  `Здравствуйте! Guldala Tulpan открыли приём заказов на сезон ${year}. Сейчас цена ниже — чем позже заказ, тем дороже. В прошлом сезоне вы брали ${took}. Посчитать на этот год?`;

// The bot's first words in a chat, word for word (Nikita, 26.10.2026): set before the model's own answer. Last season's clients
// ask for Татьяна: they hear who works with them now (Алиям 17.12.2026)
export const BOT_GREETING =
  "Здравствуйте! Это Guldala.tulpan, теплица голландских тюльпанов под Алматы. В этом сезоне с вами работает наш менеджер Гульзира.\n\nЗдесь можно узнать цены и наличие сортов, оформить или изменить заказ, задать вопрос об оплате и вывозе. Мы постараемся вам помочь.";
// the same for a client who writes in Kazakh (Алиям 14.12.2026: one language in an answer); check with a native speaker
export const BOT_GREETING_KZ =
  "Сәлеметсіз бе! Бұл Guldala.tulpan, Алматы маңындағы голланд қызғалдақтарының жылыжайы. Бұл маусымда сізбен біздің менеджер Гүлзира жұмыс істейді.\n\nМұнда сорттардың бағасы мен қолда барын біліп, тапсырыс беріп немесе оны өзгертіп, төлем мен алып кету туралы сұрақ қоюға болады. Сізге көмектесуге тырысамыз.";

// Broadcast text for one client: «Здравствуйте, {имя}!» → «Здравствуйте, Айгуль!», or «Здравствуйте!» when the name is unknown
export const BROADCAST_VARS = ["{имя}", "{магазин}"] as const;
export function fillBroadcast(text: string, c: { name: string; company: string | null }) {
  const t = text
    .replace(/(,?\s*)\{(имя|магазин)\}/g, (_, before: string, k: string) => {
      const v = (k === "имя" ? c.name : (c.company ?? "")).trim();
      return v ? before + v : "";
    })
    .replace(/^[\s,]+/, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
}
