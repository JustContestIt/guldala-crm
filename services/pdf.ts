// The order confirmation as a PDF (review 12.11.2026, П3): the letter's own text, so the two never differ.
// Attached to the letter and downloadable from the order card, to forward in WhatsApp.
// Noto Sans has Cyrillic, the Kazakh letters and ₸ (assets/fonts, SIL OFL); next.config traces it into the image
import { join } from "node:path";
import PDFDocument from "pdfkit";
import { num, tenge } from "@/lib/format";

const FONTS = join(process.cwd(), "assets/fonts");
const REGULAR = join(FONTS, "NotoSans-Regular.ttf");
const BOLD = join(FONTS, "NotoSans-Bold.ttf");

// An A4 document and its bytes once `draw` is done
function pdf(title: string, draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  // `font` here keeps pdfkit off its built-in Helvetica, which has no Cyrillic and reads files the image doesn't have
  const doc = new PDFDocument({ size: "A4", margin: 56, font: REGULAR, info: { Title: title, Author: "Guldala Tulpan" } });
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
        doc.fillColor("#1f6b45").text(url[0], { link: url[0], underline: true, lineGap: 2 }).fillColor("black");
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
  lines: { label: string; packs: number; per: number; stems: number; price: number; sum: number }[];
  discount: number;
  storageFee: number;
  total: number;
  paid: number;
  balance: number;
};

// «09 Strong Love» → the shelf number and the name apart (the label of services/orders itemRows)
export const splitLabel = (label: string) => {
  const m = /^(\d{2,3}) (.+)$/.exec(label);
  return m ? { no: m[1], name: m[2] } : { no: "", name: label };
};

// «Накладная»: what the warehouse hands out, by the shelf number (management 15.12.2026). Our own form until Алиям sends
// what it must hold: the price of a flower and the line's sum (Алиям 16.12.2026), the order's sum and what is left to pay at the gate, signatures
export const waybillPdf = (w: Waybill) =>
  pdf(`Накладная ${w.number}`, (doc) => {
    const L = 56;
    const W = doc.page.width - 2 * L;
    doc.font(BOLD).fontSize(16).text(`Накладная № ${w.number} от ${w.date}`, L);
    doc.moveDown(0.6).font(REGULAR).fontSize(10.5);
    for (const [k, v] of [
      ["Отпустил", w.from],
      ["Получатель", w.to],
      ["Получение", w.pickup],
    ])
      doc.font(BOLD).text(`${k}: `, { continued: true }).font(REGULAR).text(v);
    if (w.bouquets)
      doc
        .moveDown(0.4)
        .font(BOLD)
        .text(`Корпоративные букеты: ${num(w.bouquets)} шт${w.bouquetPrice ? ` по ${tenge(w.bouquetPrice)}` : ""}, в каждом ${num(w.lines.reduce((a, l) => a + l.per, 0))} тюльпанов`);
    doc.moveDown(0.8);

    // the table: the number first and big, it is what the shelf says
    // a bouquet's price is the bouquet's, not its flowers': no price columns then
    const n = w.bouquets ? 76 : 52;
    const priced = w.bouquets ? [] : [{ t: "Цена/шт", w: 62, a: "right" }, { t: "Сумма", w: 80, a: "right" }];
    const cols: { t: string; w: number; a: "left" | "right" }[] = [
      { t: "№", w: 40, a: "left" },
      { t: "Сорт", w: W - 40 - 3 * n - priced.reduce((a, c) => a + c.w, 0), a: "left" },
      { t: w.bouquets ? "Букетов" : "Пачек", w: n, a: "right" },
      { t: w.bouquets ? "В букете" : "В пачке", w: n, a: "right" },
      { t: "Штук", w: n, a: "right" },
      ...(priced as typeof cols),
    ];
    const row = (cells: string[], bold: boolean) => {
      const y = doc.y;
      let x = L;
      let bottom = y; // the tallest cell: a long name wraps
      cells.forEach((c, i) => {
        doc.font(bold || i === 0 ? BOLD : REGULAR).fontSize(i === 0 && !bold ? 13 : 10.5);
        doc.text(c, x + 4, y + (i === 0 && !bold ? 3 : 5), { width: cols[i].w - 8, align: cols[i].a });
        bottom = Math.max(bottom, doc.y);
        x += cols[i].w;
      });
      const h = Math.max(24, bottom - y + 4);
      doc.moveTo(L, y + h).lineTo(L + W, y + h).lineWidth(0.5).strokeColor("#999").stroke();
      doc.x = L;
      doc.y = y + h;
    };
    doc.moveTo(L, doc.y).lineTo(L + W, doc.y).lineWidth(0.5).strokeColor("#999").stroke();
    row(cols.map((c) => c.t), true);
    for (const l of w.lines) {
      const { no, name } = splitLabel(l.label);
      row([no || "—", name, num(l.packs), num(l.per), num(l.stems), ...(w.bouquets ? [] : [tenge(l.price), tenge(l.sum)])], false);
    }
    const stems = w.lines.reduce((a, l) => a + l.stems, 0);
    const packs = w.bouquets ? `${num(w.bouquets)} букетов` : `${num(w.lines.reduce((a, l) => a + l.packs, 0))} пач.`;
    doc.moveDown(0.5).font(BOLD).text(`Итого: ${packs}, ${num(stems)} шт`, L);
    doc.font(REGULAR);
    if (w.discount) doc.text(`Скидка: −${tenge(w.discount)}`);
    if (w.storageFee) doc.text(`Холодильник: ${tenge(w.storageFee)}`);
    doc.text(`Сумма заказа ${tenge(w.total)} · оплачено ${tenge(w.paid)} · ${w.balance > 0 ? `к доплате при выдаче ${tenge(w.balance)}` : "оплачен полностью"}`);

    doc.moveDown(3);
    const y = doc.y;
    doc.text("Отпустил: ____________________ / ____________ /", L, y);
    doc.text("Получил: ____________________ / ____________ /", L + W / 2 + 8, y);
    doc.fontSize(8.5).fillColor("#666").text("подпись                     расшифровка", L + 70, y + 16).text("подпись                     расшифровка", L + W / 2 + 78, y + 16).fillColor("black");
  });
