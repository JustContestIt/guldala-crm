import { requireUser } from "@/lib/auth";
import { almatyDay, dmy, dmyhm, hhmm, prettyPhone } from "@/lib/format";
import { DELIVERY_NOTE, PLACE } from "@/lib/templates";
import { orderCard } from "@/services/orders";
import { waybillPdf } from "@/services/pdf";

const METHOD = { kaspi_invoice: "Kaspi счёт", kaspi_qr: "Kaspi QR", kaspi_transfer: "Kaspi перевод", cash: "наличные", bank_transfer: "безнал по реквизитам", online: "картой онлайн" } as const;

// «Накладная» in the order card: printed for the warehouse, varieties by their shelf number (management 15.12.2026)
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const card = await orderCard((await params).id);
  if (!card) return new Response("Заказ не найден", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  const { order: o, client: c, items, payments, money: m } = card;
  const pdf = await waybillPdf({
    number: o.number,
    // an issued order's waybill carries the day it was handed out, whenever it is printed again (Nikita 17.12.2026)
    date: dmy(almatyDay(o.issuedAt ?? new Date())),
    from: `Guldala Tulpan, ${PLACE}`,
    to: [c.company, c.name, prettyPhone(c.phone)].filter(Boolean).join(", "),
    pickup: `${o.issuedAt ? `выдан ${dmyhm(o.issuedAt)}` : o.pickupDate ? `${dmy(o.pickupDate)}${o.pickupTime ? ` ${hhmm(o.pickupTime)}` : ""}` : "дата не задана"}, ${o.pickupMethod === "delivery" ? `доставка (${DELIVERY_NOTE})` : "самовывоз"}`,
    bouquets: o.bouquets,
    bouquetPrice: o.bouquetPrice,
    lines: items.map((i) => ({ label: i.substituteName ?? i.name, packs: i.qtyPacks, per: i.packSize, stems: i.qtyStems, price: i.unitPrice, sum: i.lineTotal })),
    discount: o.discountAmount,
    storageFee: o.storageFee,
    total: o.total,
    pct: o.prepaymentPct,
    prepayment: m.prepayment,
    payments: payments
      .filter((p) => p.status === "paid")
      .map((p) => ({ at: dmyhm(p.paidAt ?? p.createdAt), method: METHOD[p.method], amount: p.kind === "refund" ? -p.amount : p.amount })),
    paid: m.paid,
    printed: dmyhm(new Date()),
    comment: o.commentWaybill,
    balance: m.balance,
  });
  return new Response(new Uint8Array(pdf), {
    // no-store: a phone's browser must not show the copy it saved before the last payment (order 8150-8325, 29.12.2026)
    headers: { "content-type": "application/pdf", "cache-control": "private, no-store", "content-disposition": `inline; filename="nakladnaya-${o.number}.pdf"` },
  });
}
