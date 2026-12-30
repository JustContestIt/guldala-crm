"use client";

import { useState } from "react";
import { invoiceAction, paymentAction } from "@/app/(main)/actions";
import { tenge } from "@/lib/format";
import { ActionForm, Submit } from "./ActionForm";
import { Sheet } from "./Sheet";
import { Field } from "./ui";

// the client's list (17.12.2026) + the Kaspi invoice the manager issues in the app
const METHODS = [
  ["kaspi_qr", "Kaspi QR"],
  ["kaspi_transfer", "Kaspi перевод"],
  ["kaspi_invoice", "Kaspi счёт"],
  ["cash", "Наличные"],
  ["bank_transfer", "Безнал по реквизитам (ИП/ТОО)"],
] as const;

// now in Almaty (UTC+5 all year) as a datetime-local value
const nowLocal = () => new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 16);

// The payment window (Алиям 17.12.2026): how much, how (Kaspi QR / transfer / invoice, cash, bank details), when the money came, and the receipt.
// One window for the board card's button, a card dropped on «Предоплачен» / «Полностью оплачен» (DragBoard clicks the
// button in [data-pay]) and the order card. The sum is what really came: a part of an awaited Kaspi invoice leaves the rest awaited
// (Nikita 30.12.2026, services/orders recordPayment). A card payment is closed for its own sum, the bank's callback names it.
// No `amount` = the manager types it («Частичная оплата»)
export function PayForm({
  orderId,
  amount,
  invoice,
  label,
  title = "Оплата",
  className = "btn-primary",
}: {
  orderId: string;
  amount?: number;
  invoice?: { id: string; amount: number; method: string };
  label: string;
  title?: string;
  className?: string;
}) {
  const online = invoice?.method === "online";
  return (
    <div data-pay className="contents">
      <Sheet
        label={label}
        title={title}
        className={className}
        onOpen={(d) => {
          const at = d.querySelector<HTMLInputElement>("input[name=paidAt]");
          if (at) at.value = at.max = nowLocal();
        }}
      >
        <ActionForm toast action={online ? invoiceAction : paymentAction}>
          {invoice && online ? (
            <>
              <input type="hidden" name="paymentId" value={invoice.id} />
              <p className="text-sm">
                Оплата картой на <b className="tabular-nums">{tenge(invoice.amount)}</b>
              </p>
            </>
          ) : (
            <>
              <input type="hidden" name="id" value={orderId} />
              {invoice && <input type="hidden" name="invoiceId" value={invoice.id} />}
              <Field label="Сколько пришло, ₸">
                <input name="amount" inputMode="numeric" defaultValue={amount} className="input tabular-nums" required />
                <span className="mt-1 block text-xs text-muted">
                  {invoice ? `Выставлен счёт на ${tenge(invoice.amount)}. ` : ""}Если пришла только часть, впишите её сумму: остальное останется к оплате.
                </span>
              </Field>
              <fieldset>
                <legend className="label">Способ</legend>
                <div className="grid grid-cols-2 gap-2">
                  {METHODS.map(([v, l], i) => (
                    <label
                      key={v}
                      className="btn last:col-span-2 has-checked:border-accent has-checked:bg-mint has-checked:font-semibold has-checked:text-accent-dark has-focus-visible:outline-2 has-focus-visible:outline-accent"
                    >
                      <input type="radio" name="method" value={v} defaultChecked={invoice ? v === invoice.method : i === 0} className="sr-only" />
                      {l}
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          )}
          <Field label="Дата и время оплаты">
            <input type="datetime-local" name="paidAt" className="input" required />
          </Field>
          <ReceiptField />
          {!online && (
            <Field label="Заметка">
              <input name="note" className="input" />
            </Field>
          )}
          <Submit className="btn-primary w-full">Записать оплату</Submit>
        </ActionForm>
      </Sheet>
    </div>
  );
}

// «Чек»: a photo is shrunk here (a phone's 4 MB shot → about 0.2 MB) before it goes into the form; a PDF goes as it is
export function ReceiptField({ label = "Чек — фото или PDF, можно прикрепить и позже" }: { label?: string }) {
  const [size, setSize] = useState("");
  return (
    <Field label={label}>
      <input
        type="file"
        name="receipt"
        accept="image/*,application/pdf"
        className="input file:mr-3 file:rounded-lg file:border-0 file:bg-mint file:px-3 file:py-1 file:font-semibold file:text-accent-dark"
        onChange={async (e) => {
          const input = e.currentTarget;
          const f = input.files?.[0];
          if (!f) return setSize("");
          const small = await shrink(f);
          if (small !== f) {
            const dt = new DataTransfer();
            dt.items.add(small);
            input.files = dt.files;
          }
          setSize(`${Math.max(1, Math.round(small.size / 1024))} КБ`);
        }}
      />
      {size && <span className="mt-1 block text-xs text-muted">{size}</span>}
    </Field>
  );
}

async function shrink(f: File): Promise<File> {
  if (!f.type.startsWith("image/") || f.size < 400_000) return f;
  try {
    const img = await createImageBitmap(f);
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k);
    c.height = Math.round(img.height * k);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.82));
    return blob && blob.size < f.size ? new File([blob], `${f.name.replace(/\.[^.]+$/, "")}.jpg`, { type: "image/jpeg" }) : f;
  } catch {
    return f; // a HEIC this browser can't read: sent as is, the server takes it up to 4 MB
  }
}
