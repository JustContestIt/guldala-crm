import { requireUser } from "@/lib/auth";
import { receiptFile } from "@/services/orders";

// «Чек» of a payment in the order card (Алиям 17.12.2026): opened in the browser, a photo or a PDF
export async function GET(_: Request, { params }: { params: Promise<{ id: string; paymentId: string }> }) {
  await requireUser();
  const { id, paymentId } = await params;
  const r = /^[0-9a-f-]{36}$/i.test(paymentId) ? await receiptFile(paymentId) : null;
  if (!r || r.orderId !== id) return new Response("Чек не найден", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(new Uint8Array(r.data), {
    headers: {
      "content-type": r.type, // one of RECEIPT_TYPES: no HTML or SVG is ever served from here
      // the payment's id in the name: banks call every receipt the same, and a phone shows the first one it saw (services/pdf.ts, pdfResponse)
      "content-disposition": `inline; filename="receipt-${paymentId.slice(0, 8)}"; filename*=UTF-8''${encodeURIComponent(`${paymentId.slice(0, 8)}-${r.name}`)}`,
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=3600",
    },
  });
}
