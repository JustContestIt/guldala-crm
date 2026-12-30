// The order confirmation as a PDF (review 12.11.2026, П3): the letter's own text, so the two never differ.
// Attached to the letter and downloadable from the order card, to forward in WhatsApp.
// Noto Sans has Cyrillic, the Kazakh letters and ₸ (assets/fonts, SIL OFL); next.config traces it into the image
import { join } from "node:path";
import PDFDocument from "pdfkit";
import { dmyhm, num, tenge } from "@/lib/format";

const FONTS = join(process.cwd(), "assets/fonts");
const REGULAR = join(FONTS, "NotoSans-Regular.ttf");
const BOLD = join(FONTS, "NotoSans-Bold.ttf");

// An A4 document and its bytes once `draw` is done
function pdf(
  title: string,
  draw: (doc: PDFKit.PDFDocument) => void,
): Promise<Buffer> {
  // `font` here keeps pdfkit off its built-in Helvetica, which has no Cyrillic and reads files the image doesn't have
  const doc = new PDFDocument({
    size: "A4",
    margin: 56,
    font: REGULAR,
    info: { Title: title, Author: "Guldala Tulpan" },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  draw(doc);
  doc.end();
  return done;
}

export const letterPdf = (title: string, text: string) =>
  pdf(title, (doc) => {
    doc.font(BOLD).fontSize(18).text("Guldala Tulpan");
    doc.fontSize(13).text(title).moveDown();
    doc.font(REGULAR).fontSize(11);
    for (const line of text.split("\n")) {
      // a link as plain text can't be tapped, and wrapped mid-line it broke in two (chat 02.12.2026): its own line, clickable
      const url = /https?:\/\/\S+/.exec(line);
      if (url) {
        const before = line.slice(0, url.index).trim();
        if (before) doc.text(before, { lineGap: 2 });
        doc
          .fillColor("#1f6b45")
          .text(url[0], { link: url[0], underline: true, lineGap: 2 })
          .fillColor("black");
      } else if (line) doc.text(line, { lineGap: 2 });
      else doc.moveDown(0.6);
    }
  });

export type Waybill = {
  number: string;
  date: string; // 15.12.2026
  from: string;
  to: string; // the client: company, name, phone
  pickup: string;
  bouquets: number | null; // corporate bouquets: how many; the lines are one bouquet's varieties
  bouquetPrice: number | null; // the agreed price of one bouquet
  // label «09 Strong Love»; per = flowers in a pack (or in a bouquet); price = of one flower, sum = of the line (0 in bouquets)
  lines: {
    label: string;
    packs: number;
    per: number;
    stems: number;
    price: number;
    sum: number;
  }[];
  discount: number;
  storageFee: number;
  total: number;
  pct: number; // the prepayment %, 0 = without one
  prepayment: number;
  payments: { at: string; method: string; amount: number }[]; // the money received, oldest first (Алиям 17.12.2026)
  paid: number;
  balance: number;
  printed: string; // «29.12.2026 13:36»: an old copy left open on a phone looked like a lost payment (Nikita 30.12.2026)
  comment: string; // the manager's words for both copies, "" = none
};

// «09 Strong Love» → the shelf number and the name apart (the label of services/orders itemRows)
export const splitLabel = (label: string) => {
  const m = /^(\d{2,3}) (.+)$/.exec(label);
  return m ? { no: m[1], name: m[2] } : { no: "", name: label };
};

// «Накладная»: what the warehouse hands out, by the shelf number (management 15.12.2026). Our own form until Алиям sends
// what it must hold: the price of a flower and the line's sum (Алиям 16.12.2026), the order's sum, the prepayment, every payment
// with its time and method, paid and left (Алиям 17.12.2026), signatures. Two copies, a page each: the storekeeper keeps one,
// the client takes the other with the flowers (Алиям 17.12.2026)
export const waybillPdf = (w: Waybill) =>
  pdf(`Накладная ${w.number}`, (doc) => {
    waybillCopy(doc, w, "Экземпляр склада");
    doc.addPage();
    waybillCopy(doc, w, "Экземпляр клиента");
  });

function waybillCopy(doc: PDFKit.PDFDocument, w: Waybill, copy: string) {
  const L = 56;
  const W = doc.page.width - 2 * L;
  doc
    .font(REGULAR)
    .fontSize(9)
    .fillColor("#666")
    .text(copy, L, doc.y, { width: W, align: "right" })
    .fillColor("black");
  doc.font(BOLD).fontSize(16).text(`Накладная № ${w.number} от ${w.date}`, L);
  doc.moveDown(0.6).font(REGULAR).fontSize(10.5);
  for (const [k, v] of [
    ["Отпустил", w.from],
    ["Получатель", w.to],
    ["Получение", w.pickup],
    ...(w.comment ? [["Комментарий", w.comment]] : []),
  ])
    doc.font(BOLD).text(`${k}: `, { continued: true }).font(REGULAR).text(v);
  if (w.bouquets)
    doc
      .moveDown(0.4)
      .font(BOLD)
      .text(
        `Корпоративные букеты: ${num(w.bouquets)} шт${w.bouquetPrice ? ` по ${tenge(w.bouquetPrice)}` : ""}, в каждом ${num(w.lines.reduce((a, l) => a + l.per, 0))} тюльпанов`,
      );
  doc.moveDown(0.8);

  // the table: the number first and big, it is what the shelf says
  // a bouquet's price is the bouquet's, not its flowers': no price columns then
  const n = w.bouquets ? 76 : 52;
  const priced = w.bouquets
    ? []
    : [
        { t: "Цена/шт", w: 62, a: "right" },
        { t: "Сумма", w: 80, a: "right" },
      ];
  const cols: { t: string; w: number; a: "left" | "right" }[] = [
    { t: "№", w: 40, a: "left" },
    {
      t: "Сорт",
      w: W - 40 - 3 * n - priced.reduce((a, c) => a + c.w, 0),
      a: "left",
    },
    { t: w.bouquets ? "Букетов" : "Пачек", w: n, a: "right" },
    { t: w.bouquets ? "В букете" : "В пачке", w: n, a: "right" },
    { t: "Штук", w: n, a: "right" },
    ...(priced as typeof cols),
  ];
  // a cell written below the page's end starts a page of its own (17 varieties made 10 pages, 29.12.2026): the break comes first
  const room = (h: number) => {
    if (doc.y + h > doc.page.height - L) doc.addPage();
  };
  const row = (cells: string[], bold: boolean) => {
    room(40); // a name in two lines
    const y = doc.y;
    let x = L;
    let bottom = y; // the tallest cell: a long name wraps
    cells.forEach((c, i) => {
      doc
        .font(bold || i === 0 ? BOLD : REGULAR)
        .fontSize(i === 0 && !bold ? 13 : 10.5);
      doc.text(c, x + 4, y + (i === 0 && !bold ? 3 : 5), {
        width: cols[i].w - 8,
        align: cols[i].a,
      });
      bottom = Math.max(bottom, doc.y);
      x += cols[i].w;
    });
    const h = Math.max(24, bottom - y + 4);
    doc
      .moveTo(L, y + h)
      .lineTo(L + W, y + h)
      .lineWidth(0.5)
      .strokeColor("#999")
      .stroke();
    doc.x = L;
    doc.y = y + h;
  };
  doc
    .moveTo(L, doc.y)
    .lineTo(L + W, doc.y)
    .lineWidth(0.5)
    .strokeColor("#999")
    .stroke();
  row(
    cols.map((c) => c.t),
    true,
  );
  for (const l of w.lines) {
    const { no, name } = splitLabel(l.label);
    row(
      [
        no || "—",
        name,
        num(l.packs),
        num(l.per),
        num(l.stems),
        ...(w.bouquets ? [] : [tenge(l.price), tenge(l.sum)]),
      ],
      false,
    );
  }
  const stems = w.lines.reduce((a, l) => a + l.stems, 0);
  const packs = w.bouquets
    ? `${num(w.bouquets)} букетов`
    : `${num(w.lines.reduce((a, l) => a + l.packs, 0))} пач.`;
  // the money and the signatures stay on one page: up to 8 lines of text, the payments, the signatures
  room(15 * (8 + w.payments.length) + 90);
  doc
    .moveDown(0.5)
    .font(BOLD)
    .fontSize(10.5)
    .text(`Итого: ${packs}, ${num(stems)} шт`, L);
  doc.font(REGULAR);
  if (w.discount) doc.text(`Скидка: −${tenge(w.discount)}`);
  if (w.storageFee) doc.text(`Холодильник: ${tenge(w.storageFee)}`);
  doc
    .moveDown(0.4)
    .font(BOLD)
    .text(`Сумма заказа: ${tenge(w.total)}`);
  doc
    .font(REGULAR)
    .text(
      w.pct
        ? `Предоплата ${w.pct} %: ${tenge(w.prepayment)}`
        : "Без предоплаты",
    );
  if (w.payments.length) {
    doc.text("Платежи:");
    for (const p of w.payments)
      doc.text(`${p.at} · ${p.method} · ${tenge(p.amount)}`, L + 14);
    doc.x = L;
  }
  doc.font(BOLD).text(`Оплачено на ${w.printed}: ${tenge(w.paid)}`, L);
  doc.text(
    w.balance > 0
      ? `Остаток к оплате: ${tenge(w.balance)}`
      : "Остаток к оплате: 0 ₸, оплачен полностью",
  );
  doc.font(REGULAR);

  doc.moveDown(3);
  const y = doc.y;
  doc.text("Отпустил: ____________________ / ____________ /", L, y);
  doc.text("Получил: ____________________ / ____________ /", L + W / 2 + 8, y);
  doc
    .fontSize(8.5)
    .fillColor("#666")
    .text("подпись                     расшифровка", L + 70, y + 16)
    .text("подпись                     расшифровка", L + W / 2 + 78, y + 16)
    .fillColor("black");
}

// Every PDF opened in the browser goes through here. Android Chrome's viewer keeps the first file it saw under a name and shows it
// again whatever the cache headers say (work phone, 30.12.2026; not in incognito), so each one gets a name of its own, to the second;
// the links add ?t= for the phones that go by the address
export const pdfResponse = (file: Buffer, name: string) => {
  const at = new Date();
  return new Response(new Uint8Array(file), {
    headers: {
      "content-type": "application/pdf",
      "cache-control": "private, no-store",
      "content-disposition": `inline; filename="${name}_${dmyhm(at).replace(/\D/g, "-")}-${at.getSeconds()}.pdf"`,
    },
  });
};

export type Register = { title: string; rows: { number: string; who: string; phone: string; total: number }[] };

// «Реестр выданных заказов» for a day or a period (Алиям 17.12.2026): printed for the evening check against the storekeeper's
// copies of the waybills; the count and the sum at the bottom
export const registerPdf = (r: Register) =>
  pdf(r.title, (doc) => {
    const L = 56;
    const W = doc.page.width - 2 * L;
    const cols: { t: string; w: number; a: "left" | "right" }[] = [
      { t: "№", w: 30, a: "right" },
      { t: "Накладная", w: 90, a: "left" },
      { t: "Клиент / компания", w: W - 30 - 90 - 120 - 90, a: "left" },
      { t: "Телефон", w: 120, a: "left" },
      { t: "Сумма", w: 90, a: "right" },
    ];
    doc.font(BOLD).fontSize(15).text(r.title, L);
    doc.moveDown(0.6);
    const row = (cells: string[], bold: boolean) => {
      if (doc.y > doc.page.height - 90) doc.addPage();
      const y = doc.y;
      let x = L;
      let bottom = y;
      cells.forEach((c, i) => {
        doc.font(bold ? BOLD : REGULAR).fontSize(10);
        doc.text(c, x + 4, y + 5, { width: cols[i].w - 8, align: cols[i].a });
        bottom = Math.max(bottom, doc.y);
        x += cols[i].w;
      });
      const h = Math.max(20, bottom - y + 4);
      doc.moveTo(L, y + h).lineTo(L + W, y + h).lineWidth(0.5).strokeColor("#999").stroke();
      doc.x = L;
      doc.y = y + h;
    };
    doc.moveTo(L, doc.y).lineTo(L + W, doc.y).lineWidth(0.5).strokeColor("#999").stroke();
    row(cols.map((c) => c.t), true);
    r.rows.forEach((x, i) => row([String(i + 1), x.number, x.who, x.phone, tenge(x.total)], false));
    doc.moveDown(0.8).font(BOLD).fontSize(11).text(`Накладных: ${num(r.rows.length)}`, L);
    doc.text(`Общая сумма: ${tenge(r.rows.reduce((a, x) => a + x.total, 0))}`);
  });
