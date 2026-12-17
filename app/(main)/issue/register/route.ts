import { requireUser } from "@/lib/auth";
import { almatyDay, dmy, prettyPhone } from "@/lib/format";
import { toXlsx } from "@/lib/xlsx";
import { issuedBetween } from "@/services/orders";
import { registerPdf } from "@/services/pdf";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// «Реестр выданных заказов» from the «Выдача» screen (Алиям 17.12.2026): ?from=&to= (a day: the same date twice),
// ?format=pdf to print, xlsx to download
export async function GET(req: Request) {
  await requireUser();
  const sp = new URL(req.url).searchParams;
  const today = almatyDay(new Date());
  let from = DAY.test(sp.get("from") ?? "") ? sp.get("from")! : today;
  let to = DAY.test(sp.get("to") ?? "") ? sp.get("to")! : from;
  if (to < from) [from, to] = [to, from];
  const rows = await issuedBetween(from, to);
  const period = from === to ? dmy(from) : `${dmy(from)}–${dmy(to)}`;
  const title = `Реестр выданных заказов за ${period}`;
  const name = `Реестр выданных ${period}`;
  const list = rows.map((r) => ({ number: r.number, who: [r.company, r.name].filter(Boolean).join(", ") || "—", phone: prettyPhone(r.phone), total: r.total }));

  if (sp.get("format") === "xlsx") {
    const file = toXlsx(
      "Реестр",
      [
        { head: "Накладная", width: 14 },
        { head: "Клиент / компания", width: 34 },
        { head: "Телефон", width: 18 },
        { head: "Сумма", width: 14, kind: "money" },
      ],
      [
        ...list.map((r) => [r.number, r.who, r.phone, r.total]),
        [`Накладных: ${list.length}`, null, "Итого", list.reduce((a, r) => a + r.total, 0)],
      ],
    );
    return new Response(new Uint8Array(file), {
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="guldala-register-${from}-${to}.xlsx"; filename*=UTF-8''${encodeURIComponent(`Guldala ${name}.xlsx`)}`,
      },
    });
  }
  const pdf = await registerPdf({ title, rows: list });
  return new Response(new Uint8Array(pdf), {
    headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="guldala-register-${from}-${to}.pdf"` },
  });
}
