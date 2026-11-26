// The only door to online payments (spec §20): services never see the acquirer's HTTP.
// A new acquirer (Halyk ePay, …) = one file with a PaymentProvider, one line in PROVIDERS, PAYMENT_PROVIDER=<its name> in .env.
import { randomUUID } from "node:crypto";
import { num, obj, str } from "@/lib/json";

export type PayLink = {
  orderNumber: string;
  amount: number; // integer ₸
  phone: string; // E.164
  email: string | null;
  description: string;
  returnUrl: string; // the client comes back here, paid or not: the order page on the site
  callbackUrl: string; // where the acquirer reports the result, for those that take it per payment
};

// A callback as the CRM sees it, already proven by the provider (a signature or a status request), never the raw body
export type PayResult = { ref: string; paid: boolean; amount: number };

export interface PaymentProvider {
  name: string;
  createLink(p: PayLink): Promise<{ ref: string; url: string }>; // ref: the acquirer's id of this payment, the callback carries it
  callback(req: Request): Promise<PayResult | null>; // null: not about a payment of ours
}

// Dev and tests without an acquirer: the «payment page» is the order page itself; a payment is a POST to the webhook
export const fakePayments: PaymentProvider = {
  name: "fake",
  async createLink(p) {
    const ref = `fake-${randomUUID()}`;
    console.log(`[payments:fake] ${p.orderNumber}: ${p.amount} ₸ → ${ref}; оплатить: POST /webhooks/payments/<PAYMENT_WEBHOOK_SECRET> {"ref":"${ref}","amount":${p.amount}}`);
    return { ref, url: p.returnUrl };
  },
  async callback(req) {
    const b = obj(await req.json().catch(() => null));
    const ref = str(b.ref);
    return ref && Number.isInteger(num(b.amount)) ? { ref, amount: num(b.amount), paid: b.paid !== false } : null;
  },
};

const PROVIDERS: Record<string, PaymentProvider> = { fake: fakePayments };

// null = online payment is off: the site shows no card button and «pay now» waits for a Kaspi invoice sent by hand
export function paymentProvider(): PaymentProvider | null {
  const p = PROVIDERS[process.env.PAYMENT_PROVIDER ?? ""];
  return p && process.env.PAYMENT_WEBHOOK_SECRET && process.env.PUBLIC_URL ? p : null;
}

export const callbackUrl = () => `${process.env.PUBLIC_URL}/webhooks/payments/${process.env.PAYMENT_WEBHOOK_SECRET}`;
