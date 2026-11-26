import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { paymentProvider } from "@/integrations/payments";
import { settleOnline } from "@/services/orders";

const hash = (s: string) => createHash("sha256").update(s).digest();

// The acquirer → CRM (spec §20). Open without a session (proxy.ts): the secret in the path is the lock, the provider proves the rest.
// A database failure answers 500, so the acquirer sends the callback again.
export async function POST(req: Request, { params }: { params: Promise<{ secret: string }> }) {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET;
  const provider = paymentProvider();
  if (!secret || !provider || !timingSafeEqual(hash((await params).secret), hash(secret))) return new NextResponse(null, { status: 404 });
  const r = await provider.callback(req);
  console.log(`[payments:${provider.name}] callback ${r ? `${r.ref} ${r.paid ? "paid" : "not paid"} ${r.amount}` : "ignored"}`);
  if (r) {
    const s = await settleOnline(r);
    if (!s.ok) console.error(`[payments:${provider.name}] callback ${r.ref}: ${s.error}`);
  }
  return NextResponse.json({ ok: true });
}
