// The order confirmation by e-mail (review 09.11.2026, К23): goes when a request comes in («Новый», review 12.11.2026, П2)
// and when the order becomes «Бронь» or «Предоплачен», and again on «Отправить ещё раз». A confirmation, not a receipt; the order page on the site has the rest.
import type { Status } from "./calc";
import { dmy, dmyhm, hhmm, num, tenge } from "./format";
import { DELIVERY_NOTE, partPaid, PLACE, recipe, type OrderView } from "./templates";

export type LetterOrder = OrderView & {
  name: string;
  status: Status;
  url: string; // the client's order page on the site
};

// Statuses a letter is written for; any other one gets no letter
export const LETTER_STATUSES: Status[] = ["new", "confirmed", "prepaid", "ready"];

// the rest after the prepayment: by the season's day (call 14.12.2026), else at pickup
const restWhen = (o: LetterOrder) => (o.balanceDue ? `до ${dmy(o.balanceDue)}` : "при получении");

export function confirmationLetter(o: LetterOrder): { subject: string; text: string; html: string } {
  const request = o.status === "new";
  const booked = o.status === "confirmed";
  const hold = o.holdUntil ? dmyhm(o.holdUntil) : "";
  const part = partPaid(o); // no end date: the booking stays (Nikita 30.12.2026)
  const kept = part ? `Получили ${tenge(o.paid)}, цветы отложены за вами.` : `Цветы отложены за вами до ${hold}.`;
  const subject = request
    ? `Заказ ${o.number}: заявка получена`
    : booked
      ? `Заказ ${o.number}: ${o.invoice ? "бронь, ожидаем оплату" : part ? "бронь, часть предоплаты получена" : `бронь до ${hold}`}`
      : `Заказ ${o.number} оформлен, предоплата получена`;
  const state = request
    ? [`Проверим наличие и подтвердим бронь в WhatsApp на номер ${o.phone}, цены зафиксируем в день подтверждения.`]
    : booked
    ? o.invoice
      ? [
          kept,
          `Ожидаем оплату счёта Kaspi на ${tenge(o.invoice)}: он придёт в приложение Kaspi на номер ${o.phone}. Как только оплата поступит, заказ будет оформлен.`,
        ]
      : [
          // the client picks the % at checkout (client 17.12.2026): no list of every % to choose from any more
          part ? kept : `${kept} ${o.priceDay ? `Цены по сетке на ${dmy(o.priceDay)}` : "Договорную цену"} держим до этого срока.`,
          `${part ? `До полной предоплаты ${o.pct} % осталось` : `Чтобы закрепить бронь, внесите предоплату ${o.pct} % —`} ${tenge(o.prepaymentDue)}: ответьте на это письмо или напишите нам в WhatsApp, выставим счёт Kaspi на номер ${o.phone}.${part ? "" : ` Без предоплаты бронь снимется ${hold}, цветы вернутся в продажу.`}`,
          o.payUrl && `Предоплату ${o.pct} % можно внести картой онлайн на странице заказа: ${o.payUrl}`,
        ].filter((x): x is string => !!x)
    : [
        `Принята предоплата ${tenge(o.paid)}. Заказ оформлен, цветы закреплены за вами.`,
        o.balance > 0 ? `Остаток оплаты ${restWhen(o)}: ${tenge(o.balance)} (наличными или Kaspi).` : "Заказ оплачен полностью.",
      ];
  const pickup = o.pickupDate
    ? o.pickupMethod === "delivery"
      ? `Доставка ${dmy(o.pickupDate)}${o.pickupTime ? ` ${hhmm(o.pickupTime)}` : ""}: ${DELIVERY_NOTE}.`
      : `Выдача ${dmy(o.pickupDate)}${o.pickupTime ? ` ${hhmm(o.pickupTime)}` : ""}, самовывоз, ${PLACE}.`
    : `Дату выдачи согласуем, самовывоз с теплицы, ${PLACE}.`;
  const text = [
    o.name ? `Здравствуйте, ${o.name}!` : "Здравствуйте!",
    "",
    request ? `Мы получили вашу заявку на заказ ${o.number} в Guldala Tulpan.` : `Подтверждение заказа ${o.number} от Guldala Tulpan.`,
    ...state,
    "",
    "Состав:",
    ...(o.bouquets
      ? [`— Букеты: ${o.bouquets.count} шт × ${tenge(o.bouquets.price)} = ${tenge(o.bouquets.count * o.bouquets.price)}`, `  ${recipe(o.lines)}`]
      : o.lines.map((l) => `— ${l.name}: ${l.qtyPacks} пач. × ${l.packSize} шт × ${tenge(l.unitPrice)} = ${tenge(l.lineTotal)}`)),
    o.discount > 0 && `Скидка: ${tenge(o.discount)}`,
    o.storageFee > 0 && `Холодильник до вывоза: ${tenge(o.storageFee)}`,
    `Итого: ${tenge(o.total)}`,
    (request || booked) && o.pct > 0 && `Предоплата ${o.pct} %: ${tenge(o.prepayment)}, остаток ${tenge(o.total - o.prepayment)} ${restWhen(o)}`,
    o.prepayOff > 0 && `Цены со скидкой ${o.prepayOff} % за 100 % предоплату.`,
    "",
    pickup,
    "",
    // the site's order page lists packs: a bouquet order is followed in WhatsApp and with the manager
    ...(o.bouquets ? [] : [`Страница заказа, где видно статус и историю: ${o.url}`, ""]),
    "Guldala Tulpan",
  ]
    .filter((x) => x !== false)
    .join("\n");
  return { subject, text, html: letterHtml(o, subject, state, pickup) };
}

// The same letter in Guldala's colours (client sheet 03.12.2026: blocks, logo, phone and laptop alike). Mail clients
// keep only tables and inline styles; every value from the order is escaped
const C = { green: "#2d3d25", beige: "#f2f0e7", line: "#e6e1d3", gold: "#a8823a", muted: "#6b7266", soft: "#e4ecdc" };
const SERIF = "Georgia,'Times New Roman',serif";
const WHATSAPP = "+7 777 100 66 67";
const INSTAGRAM = "guldala.tulpan.kz";
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// a phone never breaks across lines; a link is a link
const linked = (s: string) => esc(s.replace(/\+7[\d ]{12,14}\d/g, (m) => m.replace(/ /g, "\u00a0"))).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" style="color:${C.green}">${u}</a>`);
const rows = (r: [string, string][]) =>
  r.map(([k, v]) => `<tr><td style="padding:8px 0;color:${C.muted};font-size:14px">${k}</td><td align="right" style="padding:8px 0;font-size:15px;font-weight:bold">${v}</td></tr>`).join("");
const box = (inner: string, bg = C.beige) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${bg};border-radius:12px"><tr><td style="padding:8px 18px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${inner}</table></td></tr></table>`;
const heading = (t: string) => `<h2 style="margin:28px 0 10px;font-family:${SERIF};font-size:20px;font-weight:normal;color:${C.green}">${t}</h2>`;

function letterHtml(o: LetterOrder, subject: string, state: string[], pickup: string) {
  const site = o.url.replace(/\/o\/.*$/, ""); // the site's origin, from the order link
  const title = ({ new: "Мы получили вашу заявку", confirmed: "Ваш заказ забронирован", prepaid: "Предоплата получена", ready: "Ваш заказ собран" } as Record<string, string>)[o.status] ?? subject;
  const status = ({ new: "Заявка", confirmed: o.invoice ? "Бронь, ждём оплату" : "Забронирован", prepaid: "Предоплачен", ready: "Собран" } as Record<string, string>)[o.status] ?? "";
  const stems = o.lines.reduce((a, l) => a + l.qtyPacks * l.packSize, 0);
  const cell = `padding:10px 0;border-top:1px solid ${C.line}`;
  const items = o.bouquets
    ? `<tr><td style="${cell};font-size:15px;font-weight:bold">Букеты<br><span style="font-weight:normal;font-size:13px;color:${C.muted}">${esc(recipe(o.lines))}</span></td>` +
      `<td align="center" style="${cell};font-size:14px;white-space:nowrap">${num(o.bouquets.count)} шт<br><span style="color:${C.muted}">× ${tenge(o.bouquets.price)}</span></td>` +
      `<td align="right" style="${cell};font-size:15px;font-weight:bold;white-space:nowrap">${tenge(o.bouquets.count * o.bouquets.price)}</td></tr>`
    : o.lines
    .map(
      (l) =>
        `<tr><td style="padding:10px 0;border-top:1px solid ${C.line};font-size:15px;font-weight:bold">${esc(l.name)}</td>` +
        `<td align="center" style="padding:10px 6px;border-top:1px solid ${C.line};font-size:14px;white-space:nowrap">${l.qtyPacks} пач.<br><span style="color:${C.muted}">${num(l.qtyPacks * l.packSize)} шт</span></td>` +
        `<td align="right" style="padding:10px 0;border-top:1px solid ${C.line};font-size:15px;font-weight:bold;white-space:nowrap">${tenge(l.lineTotal)}</td></tr>`,
    )
    .join("");
  const money: [string, string][] = [
    ["Итого тюльпанов", `${num(stems)} шт`],
    ...(o.discount > 0 ? [["Скидка", `−${tenge(o.discount)}`] as [string, string]] : []),
    ...(o.storageFee > 0 ? [["Холодильник до вывоза", tenge(o.storageFee)] as [string, string]] : []),
    ["Стоимость заказа", tenge(o.total)],
    ...((o.status === "prepaid" || o.status === "ready"
      ? [["Оплачено", tenge(o.paid)], ["Остаток к оплате", o.balance > 0 ? tenge(o.balance) : "оплачено полностью"]]
      : [[`Предоплата ${o.pct} %`, tenge(o.prepayment)], [`Остаток ${restWhen(o)}`, tenge(o.total - o.prepayment)]]) as [string, string][]),
  ];
  const when = o.pickupDate ? `${dmy(o.pickupDate)}${o.pickupTime ? `, ${hhmm(o.pickupTime)}` : ""}` : "согласуем";
  const where = o.pickupMethod === "delivery" ? `Доставка: ${DELIVERY_NOTE}` : `Самовывоз: ${PLACE}`;
  const button = (href: string, label: string, dark = true) =>
    `<a href="${esc(href)}" style="display:inline-block;margin:6px 4px;padding:14px 28px;border-radius:999px;background:${dark ? C.green : C.soft};color:${dark ? "#ffffff" : C.green};font-size:16px;font-weight:bold;text-decoration:none">${label}</a>`;
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.beige}">
<div style="display:none;max-height:0;overflow:hidden">${esc(state[0] ?? "")}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.beige}"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:16px;font-family:Arial,Helvetica,sans-serif;color:#1f2a1c">
<tr><td style="padding:22px 24px;border-bottom:1px solid ${C.line}"><table role="presentation" cellpadding="0" cellspacing="0"><tr>
${site ? `<td style="padding-right:14px"><img src="${esc(site)}/mail/logo.png" width="64" height="64" alt="Guldala Tulpan" style="display:block;border:0"></td>` : ""}
<td><div style="font-family:${SERIF};font-size:26px;color:${C.green}">Guldala</div><div style="font-size:11px;letter-spacing:3px;color:${C.gold}">ТЕПЛИЧНОЕ ХОЗЯЙСТВО</div></td>
</tr></table></td></tr>
<tr><td style="padding:24px 24px 28px">
<h1 style="margin:0 0 12px;font-family:${SERIF};font-size:26px;font-weight:normal;color:${C.green}">${esc(title)}</h1>
<p style="margin:0 0 6px;font-size:15px;line-height:1.5">${o.name ? `Здравствуйте, ${esc(o.name)}!` : "Здравствуйте!"}</p>
${state.map((x) => `<p style="margin:0 0 6px;font-size:15px;line-height:1.5">${linked(x)}</p>`).join("\n")}
<div style="height:14px"></div>
${box(rows([["Номер заказа", esc(o.number)], ["Статус", `<span style="display:inline-block;padding:3px 12px;border-radius:999px;background:${C.soft};color:${C.green}">${status}</span>`], ...(o.holdUntil ? [["Бронь действует до", dmyhm(o.holdUntil)] as [string, string]] : [])]))}
${heading("Состав заказа")}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:0 0 6px;font-size:12px;color:${C.muted}">Цвет</td><td align="center" style="padding:0 6px 6px;font-size:12px;color:${C.muted}">Количество</td><td align="right" style="padding:0 0 6px;font-size:12px;color:${C.muted}">Стоимость</td></tr>${items}</table>
<div style="height:14px"></div>
${box(rows(money), C.soft)}
${o.prepayOff > 0 ? `<p style="margin:8px 0 0;font-size:13px;color:${C.muted}">Цены со скидкой ${o.prepayOff} % за 100 % предоплату.</p>` : ""}
${heading("Получение")}
${box(rows([["Дата и время", esc(when)], ["Адрес", esc(where)]]))}
<div style="padding:24px 0 4px;text-align:center">${o.payUrl ? button(o.payUrl, "Оплатить картой", false) : ""}${o.bouquets ? "" : button(o.url, "Перейти к моему заказу →")}</div>
</td></tr>
<tr><td style="padding:18px 24px 22px;border-top:1px solid ${C.line};font-size:14px;line-height:1.7">
<b>Остались вопросы? Мы всегда на связи:</b><br>
WhatsApp <a href="https://wa.me/${WHATSAPP.replace(/\D/g, "")}" style="color:${C.green}">${WHATSAPP}</a><br>
Instagram <a href="https://instagram.com/${INSTAGRAM}" style="color:${C.green}">@${INSTAGRAM}</a>${site ? `<br>Сайт <a href="${esc(site)}" style="color:${C.green}">${esc(site.replace(/^https?:\/\//, ""))}</a>` : ""}<br>
<span style="color:${C.muted}">${esc(PLACE)}</span>
</td></tr>
</table></td></tr></table></body></html>`;
}
