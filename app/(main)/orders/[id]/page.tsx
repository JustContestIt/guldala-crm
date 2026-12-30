import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  agreedPriceAction,
  cancelAction,
  commentAction,
  discountAction,
  editItemsAction,
  extendHoldAction,
  invoiceAction,
  issueAction,
  mailAction,
  paymentAction,
  pctAction,
  receiptAction,
  statusAction,
  substituteAction,
} from "@/app/(main)/actions";
import { ActionForm, Submit } from "@/components/ActionForm";
import { Composer } from "@/components/Composer";
import { PayForm, ReceiptField } from "@/components/PayForm";
import { Sheet } from "@/components/Sheet";
import { Stepper } from "@/components/Stepper";
import { BackLink, Field, StatusBadge } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { left, payReady, pickupOf } from "@/lib/board";
import { discountAmount } from "@/lib/calc";
import { describeEvent } from "@/lib/events";
import { LETTER_STATUSES } from "@/lib/letters";
import { almatyDay, dm, dmhm, numbered, prettyPhone, tenge } from "@/lib/format";
import { lineLabel } from "@/lib/colors";
import { pctOptions } from "@/lib/settings";
import { ORDER_TEMPLATES, orderText, recipe, type OrderTemplate } from "@/lib/templates";
import { tulips } from "@/services/catalog";
import { orderCard, orderView } from "@/services/orders";

// «Body Builder (белые)»: the color beside every variety name, as in «Вручную» (call 14.12.2026)
const colorOf = (p: { color: string | null; tulipType: string | null }) => lineLabel(p.color, p.tulipType).toLowerCase().replace(" классические", "");

export const metadata: Metadata = { title: "Заказ" };

const METHOD = { kaspi_invoice: "Kaspi счёт", kaspi_qr: "Kaspi QR", kaspi_transfer: "Kaspi перевод", cash: "Наличные", bank_transfer: "Безнал по реквизитам", online: "Картой онлайн" } as const;
const PAY_STATUS = { pending: "ожидается оплата", paid: "оплачено", cancelled: "отменён" } as const;

// datetime-local value in Almaty time (UTC+5 all year)
const localInput = (d: Date) => new Date(d.getTime() + 5 * 3_600_000).toISOString().slice(0, 16);

export default async function OrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ msg?: string }> }) {
  const user = await requireUser();
  const [{ id }, { msg }] = await Promise.all([params, searchParams]);
  const card = await orderCard(id);
  if (!card) notFound();
  const { order: o, client, items, payments, events, season, money: m } = card;
  const s = season.settings;
  const owner = user.role === "owner";
  const editable = ["new", "confirmed", "prepaid", "ready"].includes(o.status);
  const allProducts = editable ? (await tulips()).filter((p) => p.isActive) : [];

  const view = orderView(card);
  const templates = (Object.keys(ORDER_TEMPLATES) as OrderTemplate[])
    .filter((k) => (k !== "ready" || s.ready_status_enabled) && (k === "hold_expired") === (o.status === "expired"))
    .map((k) => ({ key: k, label: ORDER_TEMPLATES[k], text: orderText(k, view) }));
  const composer = (
    <section id="msg" className="card space-y-2">
      <h2>Написать клиенту</h2>
      <Composer
        key={templates.map((t) => t.text).join("|")} // the order changed → fresh texts, not the old draft
        templates={templates}
        phone={client.phone}
        orderId={o.id}
        initial={msg}
      />
    </section>
  );
  const payDefault = o.status === "confirmed" && m.prepaymentDue > 0 ? m.prepaymentDue : m.balance;
  // a Kaspi invoice already sent (or a card payment the client started on the site) is the payment to close in one tap — a second record would pay twice
  const invoice = payments.find((p) => p.status === "pending");
  const agreed = (o.agreedClassic ?? o.agreedDouble) !== null;
  const issuable = o.status === "prepaid" || o.status === "ready";
  // only lines with a same-type color to swap to (or a swap to undo)
  const subs = items
    .map((i) => ({ i, alts: allProducts.filter((p) => p.tulipType === i.tulipType && p.id !== i.productId) }))
    .filter(({ i, alts }) => alts.length > 0 || i.substituteProductId);

  return (
    <div className="space-y-4">
      <BackLink href="/orders">Заказы</BackLink>

      <header className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-sm text-muted tabular-nums">{o.number}</h1>
          <span className="flex flex-wrap justify-end gap-1">
            {/* a Kaspi invoice is out and not paid yet (review 09.11.2026, К29) */}
            {invoice && <span className="inline-flex rounded-full bg-warn-bg px-2.5 py-0.5 text-xs font-semibold text-warn">Ожидается оплата</span>}
            {/* the client told the bot they are ready to pay (10.12.2026) */}
            {payReady(o) && !invoice && <span className="inline-flex rounded-full bg-mint px-2.5 py-0.5 text-xs font-semibold text-accent-dark">Клиент готов оплатить: выставьте счёт</span>}
            <StatusBadge status={o.status} />
          </span>
        </div>
        <p className="text-lg font-bold">{[client.company, client.name].filter(Boolean).join(" · ") || "Без имени"}</p>
        <p className="flex flex-wrap gap-3 text-sm">
          <a href={`tel:${client.phone}`} className="text-accent underline">
            {prettyPhone(client.phone)}
          </a>
          <a href={`https://wa.me/${client.phone.slice(1)}`} target="_blank" rel="noopener noreferrer" className="text-accent underline">
            WhatsApp
          </a>
          <Link href={`/clients/${client.id}#chat`} className="text-accent underline">
            Переписка
          </Link>
        </p>
      </header>

      {msg && composer}

      <section className="card space-y-1.5 text-sm">
        <div className="flex items-baseline justify-between">
          <span className="text-muted">Сумма</span>
          <span className="text-2xl font-extrabold tabular-nums">{tenge(o.total)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted">Оплачено</span>
          <span className="tabular-nums">{tenge(m.paid)}</span>
        </div>
        <div className="flex justify-between">
          {o.prepaymentPct === 0 ? (
            <span className="rounded-md bg-warn-bg px-1.5 font-semibold text-warn">Без предоплаты</span>
          ) : (
            <span className="text-muted">Предоплата {o.prepaymentPct}%</span>
          )}
          <span className="tabular-nums">
            {tenge(m.prepayment)}
            {m.prepaymentDue > 0 && o.status === "confirmed" && <span className="text-up"> · осталось {tenge(m.prepaymentDue)}</span>}
          </span>
        </div>
        {/* the client picks another %: the price follows the grid of the booking day (review 09.11.2026, К28) */}
        {(o.status === "new" || o.status === "confirmed") && !invoice && (
          <>
            <ActionForm toast action={pctAction} className="space-y-2 py-1">
              <input type="hidden" name="id" value={o.id} />
              <div className="flex gap-1" role="group" aria-label="Процент предоплаты">
                {pctOptions(s).map((v) => (
                  <Submit key={v} name="pct" value={String(v)} className={`min-h-9 min-w-0 flex-1 px-0 text-xs ${v === o.prepaymentPct ? "btn-primary" : ""}`}>
                    {v ? `${v}%` : "Без"}
                  </Submit>
                ))}
              </div>
            </ActionForm>
            {/* any whole % for this one order, e.g. 25 (Алиям 17.12.2026): the prepayment and the rest follow */}
            <ActionForm toast action={pctAction} className="flex flex-wrap items-center gap-2 pb-1">
              <input type="hidden" name="id" value={o.id} />
              <label htmlFor="own-pct" className="text-muted">
                Свой процент
              </label>
              <input id="own-pct" name="pct" type="number" inputMode="numeric" min={0} max={100} step={1} required placeholder="%" className="input min-h-9 w-20" />
              <Submit className="min-h-9 text-xs">Применить</Submit>
            </ActionForm>
          </>
        )}
        <div className="flex justify-between">
          <span className="text-muted">К оплате</span>
          <b className="tabular-nums">{tenge(m.balance)}</b>
        </div>
        {o.status === "confirmed" && o.holdUntil && (
          <div className="flex justify-between">
            <span className="text-muted">Бронь до</span>
            <b>
              {dmhm(o.holdUntil)} · {left(o.holdUntil)}
            </b>
          </div>
        )}
        <div className="flex justify-between">
          <span className="text-muted">Цена</span>
          <span>{agreed ? "договорная" : o.priceLockedAt ? `зафиксирована ${dm(almatyDay(o.priceLockedAt))}` : "по сетке на сегодня"}</span>
        </div>
        <div className="flex justify-between gap-3">
          <span className="text-muted">{o.issuedAt ? "Выдан" : "Выдача"}</span>
          <span className="text-right">
            {pickupOf(o) ?? "дата не задана"}
            {o.pickupMethod === "delivery" ? ", доставка" : ", самовывоз"}
            {o.storageRequested && ", холодильник"}
          </span>
        </div>
        {o.status === "cancelled" && o.cancelReason && <p className="text-up">Отменён: {o.cancelReason}</p>}
      </section>

      <section className="card space-y-2">
        <div className="flex items-center justify-between gap-3">
          <h2>Состав</h2>
          {/* printed for the warehouse: varieties by their shelf number (management 15.12.2026) */}
          <a href={`/orders/${o.id}/nakladnaya?t=${new Date().getTime()}`} target="_blank" className="btn min-h-9 shrink-0 text-xs">
            Накладная
          </a>
        </div>
        {o.bouquets !== null && (
          // corporate bouquets (Nikita 15.12.2026): the agreed price of one; the lines below are one bouquet's varieties
          <p className="flex justify-between gap-2 rounded-xl bg-mint px-3 py-2 text-sm text-accent-dark">
            <span className="font-semibold">
              Корпоративные букеты: {o.bouquets} шт × {tenge(o.bouquetPrice ?? 0)}
              <span className="block font-normal">{recipe(view.lines)}</span>
            </span>
            <b className="tabular-nums">{tenge(o.bouquets * (o.bouquetPrice ?? 0))}</b>
          </p>
        )}
        <ul className="divide-y divide-line text-sm">
          {items.map((i) => (
            <li key={i.id} className="py-2">
              <div className="flex justify-between gap-2">
                <span className={i.substituteName ? "text-muted line-through" : "font-medium"}>{i.name}</span>
                {o.bouquets === null && <b className="tabular-nums">{tenge(i.lineTotal)}</b>}
              </div>
              {i.substituteName && (
                <p className="font-medium">
                  → {i.substituteName}
                  {i.substitutionNote && <span className="font-normal text-muted"> · {i.substitutionNote}</span>}
                </p>
              )}
              <p className="text-muted">
                {o.bouquets === null ? `${i.qtyPacks} пач. × ${i.packSize} шт × ${tenge(i.unitPrice)}` : `${i.packSize} в букете, всего ${i.qtyStems} шт`}
                {i.issuedStems > 0 && o.status !== "issued" && ` · выдано ${i.issuedStems} шт`}
              </p>
            </li>
          ))}
        </ul>
        {o.discountAmount > 0 && (
          <p className="flex justify-between text-sm">
            <span className="text-muted">Скидка{o.discountReason && ` · ${o.discountReason}`}</span>
            <span className="tabular-nums">−{tenge(o.discountAmount)}</span>
          </p>
        )}
        {o.storageFee > 0 && (
          <p className="flex justify-between text-sm">
            <span className="text-muted">Холодильник до вывоза · {view.storageDays} дн.</span>
            <span className="tabular-nums">{tenge(o.storageFee)}</span>
          </p>
        )}
      </section>

      <div className="space-y-2">
        {o.status === "new" && (
          <ActionForm action={statusAction}>
            <input type="hidden" name="id" value={o.id} />
            <input type="hidden" name="op" value="confirm" />
            <Submit className="btn-primary w-full">Подтвердить бронь</Submit>
          </ActionForm>
        )}
        {o.status === "expired" && (
          <ActionForm action={statusAction}>
            <input type="hidden" name="id" value={o.id} />
            <input type="hidden" name="op" value="resume" />
            <Submit className="btn-primary w-full">Возобновить бронь по {agreed ? "договорной" : "сегодняшней"} цене</Submit>
          </ActionForm>
        )}
        {/* the balance is paid before the waybill (Алиям 17.12.2026): «На выдаче» only once nothing is owed */}
        {issuable && m.balance > 0 && !invoice && (
          <PayForm orderId={o.id} amount={m.balance} label={`Остаток ${tenge(m.balance)} получен`} title="Оплата остатка" className="btn-primary w-full" />
        )}
        {issuable && m.balance > 0 && invoice && (
          <PayForm orderId={o.id} amount={invoice.amount} invoice={invoice} label={`Счёт ${tenge(invoice.amount)} оплачен`} title="Счёт оплачен" className="btn-primary w-full" />
        )}
        {o.status === "prepaid" && s.ready_status_enabled && m.balance <= 0 && (
          <ActionForm action={statusAction}>
            <input type="hidden" name="id" value={o.id} />
            <input type="hidden" name="op" value="ready" />
            <Submit className="btn-primary w-full">Клиент приехал — на выдачу</Submit>
          </ActionForm>
        )}

        {o.status === "confirmed" && m.prepaymentDue > 0 &&
          (invoice ? (
            <PayForm
              orderId={o.id}
              amount={invoice.amount}
              invoice={invoice}
              label={invoice.method === "online" ? `Оплата картой ${tenge(invoice.amount)} поступила` : `Счёт Kaspi ${tenge(invoice.amount)} оплачен`}
              title="Счёт оплачен"
              className="btn-primary w-full"
            />
          ) : (
            <>
            {/* the invoice is the manager's (10.12.2026): issued by hand in the Kaspi app, the tap here tells the client it is out */}
            <ActionForm action={paymentAction} className="space-y-2">
              <p className="text-sm text-muted">
                Выставьте счёт Kaspi на {tenge(m.prepaymentDue)} на номер {prettyPhone(client.phone)} в приложении Kaspi и отметьте здесь: клиенту уйдёт сообщение, что счёт выставлен.
              </p>
              <input type="hidden" name="id" value={o.id} />
              <input type="hidden" name="amount" value={m.prepaymentDue} />
              <input type="hidden" name="method" value="kaspi_invoice" />
              <input type="hidden" name="pending" value="on" />
              <Submit className="btn-primary w-full">Счёт Kaspi на {tenge(m.prepaymentDue)} выставлен</Submit>
            </ActionForm>
            {/* the money already came: the payment window (sum, method, time, receipt — Алиям 17.12.2026) */}
            <PayForm orderId={o.id} amount={m.prepaymentDue} label={`Предоплата ${tenge(m.prepaymentDue)} получена`} title="Предоплата получена" className="w-full" />
            </>
          ))}

        {/* nothing is handed out with a debt (Nikita 17.12.2026): the balance goes through the payment window above first */}
        {issuable && m.balance <= 0 && (
          <ActionForm action={issueAction}>
            <input type="hidden" name="id" value={o.id} />
            <Submit className="btn-primary w-full" confirm={`Выдать ${o.number} целиком?`}>
              Выдать заказ
            </Submit>
          </ActionForm>
        )}

        {o.status === "confirmed" && o.holdUntil && (
          <ActionForm action={extendHoldAction}>
            <input type="hidden" name="id" value={o.id} />
            <input type="hidden" name="until" value={localInput(new Date(o.holdUntil.getTime() + s.hold_days * 86_400_000))} />
            <Submit className="w-full">Продлить бронь на {s.hold_days} дн.</Submit>
          </ActionForm>
        )}

      </div>

      <div className="grid grid-cols-2 gap-2">
        {["confirmed", "prepaid", "ready", "issued"].includes(o.status) && m.balance > 0 && (
          <PayForm
            orderId={o.id}
            amount={payDefault}
            label={o.status === "confirmed" || issuable ? "Другая оплата" : "Отметить оплату"}
            title={o.status === "confirmed" || issuable ? "Другая сумма или способ оплаты" : "Отметить оплату"}
            className=""
          />
        )}

        {editable && owner && o.bouquets === null && (
          <Sheet label="Изменить состав">
            <ActionForm action={editItemsAction}>
              <input type="hidden" name="id" value={o.id} />
              {o.priceLockedAt && !agreed && <p className="text-sm text-muted">Цена зафиксирована: добавленные пачки пойдут по сегодняшней сетке отдельной строкой.</p>}
              {items.map((i) => (
                <Field key={i.id} label={`${i.substituteName ?? i.name}, пачек (0 — убрать)`}>
                  <Stepper name={`qty:${i.id}`} defaultValue={i.qtyPacks} label={`${i.substituteName ?? i.name}, пачек`} />
                </Field>
              ))}
              {[0, 1].map((n) => (
                // minmax(0, …): a long variety name in the select widened the sheet past the phone's edge (call 14.12.2026, photo 9)
                <div key={n} className="grid grid-cols-[minmax(0,1fr)_8.5rem] gap-2">
                  <select name="addProduct" aria-label="Добавить цвет" className="input" defaultValue="">
                    <option value="">+ добавить цвет</option>
                    {allProducts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {numbered(p.name, p.number)} ({colorOf(p)})
                      </option>
                    ))}
                  </select>
                  <Stepper name="addPacks" label="Пачек нового цвета" />
                </div>
              ))}
              <Submit>Сохранить состав</Submit>
            </ActionForm>
          </Sheet>
        )}

        {editable && subs.length > 0 && (
          <Sheet label="Замена цвета">
            <div className="divide-y divide-line">
              {subs.map(({ i, alts }) => (
                <ActionForm key={i.id} action={substituteAction} className="grid grid-cols-2 gap-2 py-3 first:pt-0">
                  <input type="hidden" name="itemId" value={i.id} />
                  <Field label={`${i.name} · ${i.qtyPacks} пач.`} className="col-span-2">
                    <select name="substituteId" defaultValue={i.substituteProductId ?? ""} className="input">
                      <option value="">без замены</option>
                      {alts.map((p) => (
                        <option key={p.id} value={p.id}>
                          {numbered(p.name, p.number)} ({colorOf(p)})
                        </option>
                      ))}
                    </select>
                  </Field>
                  <input name="note" defaultValue={i.substitutionNote ?? ""} placeholder="согласовано с клиентом…" aria-label="Пометка" className="input" />
                  <Submit>Сохранить</Submit>
                </ActionForm>
              ))}
            </div>
          </Sheet>
        )}

        {/* the manager's own price of a tulip (Nikita 30.12.2026): a field for each type the order has */}
        {o.bouquets === null && !["issued", "cancelled"].includes(o.status) && (
          <Sheet label="Цена за тюльпан">
            <ActionForm action={agreedPriceAction}>
              <input type="hidden" name="id" value={o.id} />
              {(
                [
                  ["classic", "agreedClassic", "Классические, ₸ за шт", o.agreedClassic],
                  ["double", "agreedDouble", "Пионовидные, ₸ за шт", o.agreedDouble],
                ] as const
              ).map(([type, name, label, value]) => {
                const line = items.find((i) => i.tulipType === type);
                return line ? (
                  <Field key={name} label={label}>
                    <input name={name} inputMode="numeric" maxLength={7} defaultValue={value ?? ""} placeholder={`сейчас ${line.unitPrice}`} className="input text-lg font-semibold" />
                  </Field>
                ) : (
                  value !== null && <input key={name} type="hidden" name={name} value={value} />
                );
              })}
              <p className="text-sm text-muted">Договорная цена действует на весь заказ вместо сетки. Пустое поле — снова цена CRM. Клиенту сообщение само не уйдёт.</p>
              <Submit>Сохранить цену</Submit>
            </ActionForm>
          </Sheet>
        )}

        {owner && !["issued", "cancelled"].includes(o.status) && (
          <Sheet label="Скидка">
            <ActionForm action={discountAction} className="grid grid-cols-2 gap-3">
              <input type="hidden" name="id" value={o.id} />
              {/* 1, 2, 5 or 10 % first, a sum of its own below (call 14.12.2026 + Nikita's answer); the order keeps the sum in ₸ */}
              <div className="col-span-2 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Скидка">
                {[0, 1, 2, 5, 10].map((pct) => {
                  const amount = discountAmount(o.subtotal, pct);
                  return (
                    <label key={pct} className={`btn min-h-11 gap-2 text-sm has-checked:border-accent has-checked:bg-mint has-checked:text-accent-dark ${pct ? "" : "col-span-2"}`}>
                      <input type="radio" name="amount" value={amount} defaultChecked={amount === o.discountAmount} className="sr-only" />
                      {pct ? `${pct}% · −${tenge(amount)}` : "Без скидки"}
                    </label>
                  );
                })}
              </div>
              <Field label="Или своя сумма, ₸">
                <input name="custom" inputMode="numeric" placeholder="например 15 000" className="input" />
              </Field>
              <Field label="Причина">
                <input name="reason" defaultValue={o.discountReason ?? ""} className="input" />
              </Field>
              <div className="col-span-2">
                <Submit>Сохранить скидку</Submit>
              </div>
            </ActionForm>
          </Sheet>
        )}

        {["new", "confirmed", "prepaid", "ready"].includes(o.status) && (
          <Sheet label="Отменить заказ" className="btn-danger col-span-2">
            <ActionForm action={cancelAction} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="id" value={o.id} />
              <Field label="Причина" className="flex-1">
                <input name="reason" className="input" required />
              </Field>
              <Submit className="btn-danger" confirm={`Отменить ${o.number}?`}>
                Отменить
              </Submit>
            </ActionForm>
          </Sheet>
        )}
      </div>

      {!msg && composer}

      {/* К23: the letter goes by itself on «Бронь» and «Предоплачен»; here it goes again */}
      {LETTER_STATUSES.includes(o.status) && (
        <section className="card space-y-2 text-sm">
          <div className="flex items-center justify-between gap-3">
            <h2>Письмо-подтверждение</h2>
            {/* the same text as a file, to send in WhatsApp (review 12.11.2026, П3) */}
            <a href={`/orders/${o.id}/pdf?t=${new Date().getTime()}`} target="_blank" className="btn min-h-9 shrink-0 text-xs">
              PDF
            </a>
          </div>
          {client.email ? (
            <ActionForm toast action={mailAction} className="flex items-center justify-between gap-3">
              <input type="hidden" name="id" value={o.id} />
              <span className="min-w-0 truncate">{client.email}</span>
              <Submit className="min-h-9 shrink-0 text-xs">
                {events.some(({ e }) => e.type === "message_sent" && e.payload.template === "mail") ? "Отправить ещё раз" : "Отправить"}
              </Submit>
            </ActionForm>
          ) : (
            <p className="text-muted">
              Почты нет.{" "}
              <Link href={`/clients/${client.id}`} className="text-accent underline">
                Добавить в карточке клиента
              </Link>
            </p>
          )}
        </section>
      )}

      {payments.length > 0 && (
        <section className="card space-y-2">
          <h2>Платежи</h2>
          <ul className="divide-y divide-line text-sm">
            {payments.map((p) => (
              <li key={p.id} className="py-2">
                <div className="flex justify-between gap-2">
                  <span>
                    {METHOD[p.method]}
                    {p.invoiceRef && ` · ${p.invoiceRef}`} · <span className={p.status === "pending" ? "text-warn" : "text-muted"}>{PAY_STATUS[p.status]}</span>
                  </span>
                  <b className={`tabular-nums ${p.status === "cancelled" ? "text-muted line-through" : ""}`}>
                    {p.kind === "refund" ? "−" : ""}
                    {tenge(p.amount)}
                  </b>
                </div>
                <p className="flex flex-wrap items-center gap-x-3 text-muted">
                  <span>
                    {dmhm(p.paidAt ?? p.createdAt)}
                    {p.note && ` · ${p.note}`}
                  </span>
                  {card.receipts.has(p.id) && (
                    <a href={`/orders/${o.id}/receipt/${p.id}`} target="_blank" rel="noopener" className="font-semibold text-accent underline">
                      Чек
                    </a>
                  )}
                </p>
                {p.status === "paid" && (
                  // the receipt often comes after the money (Алиям 17.12.2026)
                  <div className="mt-2">
                    <Sheet label={card.receipts.has(p.id) ? "Заменить чек" : "Прикрепить чек"} title={`Чек к оплате ${tenge(p.amount)}`} className="min-h-9 text-xs">
                      <ActionForm toast action={receiptAction}>
                        <input type="hidden" name="paymentId" value={p.id} />
                        <ReceiptField label="Чек — фото или PDF" />
                        <Submit className="btn-primary w-full">Прикрепить</Submit>
                      </ActionForm>
                    </Sheet>
                  </div>
                )}
                {p.status === "pending" && (
                  <div className="mt-2 flex gap-2">
                    <PayForm orderId={o.id} amount={p.amount} invoice={p} label="Оплачено" title="Счёт оплачен" className="btn-primary min-h-9 text-xs" />
                    <ActionForm action={invoiceAction} className="">
                      <input type="hidden" name="paymentId" value={p.id} />
                      <button name="op" value="cancel" className="btn min-h-9 text-xs">
                        Отменить счёт
                      </button>
                    </ActionForm>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card space-y-2">
        {o.commentClient && (
          <p className="text-sm">
            <span className="text-muted">Клиент: </span>
            {o.commentClient}
          </p>
        )}
        <ActionForm action={commentAction} className="space-y-2">
          <input type="hidden" name="id" value={o.id} />
          <Field label="Внутренний комментарий">
            <textarea name="comment" rows={2} defaultValue={o.commentInternal} className="input" />
          </Field>
          <Field label="Комментарий в накладной (его увидит и клиент)">
            <textarea name="commentWaybill" rows={2} maxLength={500} defaultValue={o.commentWaybill} className="input" />
          </Field>
          <Submit className="min-h-9 text-xs">Сохранить</Submit>
        </ActionForm>
      </section>

      <section className="card space-y-2">
        <h2>Журнал</h2>
        <ul className="space-y-1.5 text-sm">
          {events.map(({ e, actor }) => (
            <li key={e.id}>
              <span className="text-muted">{dmhm(e.createdAt)}</span> {describeEvent(e)}
              <span className="text-muted"> · {actor ?? (e.actorType === "system" ? "система" : "клиент")}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
