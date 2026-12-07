// The order confirmation as a PDF (review 12.11.2026, П3): the letter's own text, so the two never differ.
// Attached to the letter and downloadable from the order card, to forward in WhatsApp.
// Noto Sans has Cyrillic, the Kazakh letters and ₸ (assets/fonts, SIL OFL); next.config traces it into the image
import { join } from "node:path";
import PDFDocument from "pdfkit";

const FONTS = join(process.cwd(), "assets/fonts");
const REGULAR = join(FONTS, "NotoSans-Regular.ttf");
const BOLD = join(FONTS, "NotoSans-Bold.ttf");

export function letterPdf(title: string, text: string): Promise<Buffer> {
  // `font` here keeps pdfkit off its built-in Helvetica, which has no Cyrillic and reads files the image doesn't have
  const doc = new PDFDocument({ size: "A4", margin: 56, font: REGULAR, info: { Title: title, Author: "Guldala Tulpan" } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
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
  doc.end();
  return done;
}
