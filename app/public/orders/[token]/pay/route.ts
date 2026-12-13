import { NextResponse } from "next/server";
import { allow } from "@/lib/ratelimit";
import { payOrder } from "@/services/public";
import { refuse } from "../../../lib";
import { loggedRoute } from "@/services/journal";

// The site's «Оплатить картой» (spec §20): every press is a new link from the acquirer, so a few per hour per order
export const POST = loggedRoute("Оплата картой с сайта", async (_: Request, { params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params;
  if (!allow(`pay:${token}`, 10)) return refuse("Слишком много попыток оплаты. Попробуйте через час или напишите нам в WhatsApp.", 429);
  const r = await payOrder(token);
  return r.ok ? NextResponse.json({ url: r.url }) : refuse(r.error);
});
