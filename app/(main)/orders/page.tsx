import { desc } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { closeLeadAction, invoiceAction, issueAction, paymentAction, statusAction } from "@/app/(main)/actions";
import { ActionForm, Submit } from "@/components/ActionForm";
import { DragBoard } from "@/components/DragBoard";
import { db } from "@/db";
import { seasons } from "@/db/schema";
import { balanceOf, BOARD, COL_HINT, COL_LABEL, dueOf, groupBoard, left, paidLine, payReady, waiting } from "@/lib/board";
import { dmhm, prettyPhone, tenge } from "@/lib/format";
import { DROP_LABEL, invoicePaidQ } from "@/lib/status";
import { currentSeason } from "@/services/catalog";
import { leads } from "@/services/messages";
import { orderList, pendingInvoices, type OrderListRow } from "@/services/orders";

export const metadata: Metadata = { title: "Заказы (сайт + ручные)" };

const who = (r: { company: string | null; name: string; phone?: string }) => r.company || r.name || (r.phone ? prettyPhone(r.phone) : "—");
const small = "min-h-9 w-full text-xs";

// The one next step of a card, a tap away from the board; anything else is on the order card
function NextStep({ r, invoice, ready }: { r: OrderListRow; invoice?: { id: string; amount: number; method: string }; ready: boolean }) {
  const bal = balanceOf(r);
  if (r.status === "prepaid" && ready)
    // packed and waiting for the client; a client who comes earlier is issued from the order card or by a drag to «Выдан»
    return (
      <ActionForm toast action={statusAction} className="">
        <input type="hidden" name="id" value={r.id} />
        <input type="hidden" name="op" value="ready" />
        <Submit className={`btn-primary ${small}`}>Собран — на выдачу</Submit>
      </ActionForm>
    );
  if (r.status === "new" || r.status === "expired")
    return (
      <ActionForm toast action={statusAction} className="">
        <input type="hidden" name="id" value={r.id} />
        <input type="hidden" name="op" value={r.status === "new" ? "confirm" : "resume"} />
        <Submit className={`btn-primary ${small}`}>{r.status === "new" ? "Подтвердить" : "Возобновить"}</Submit>
      </ActionForm>
    );
  if (r.status === "confirmed")
    // an invoice already sent is the payment to close — a second record would pay twice
    return invoice ? (
      <ActionForm toast action={invoiceAction} className="">
        <input type="hidden" name="paymentId" value={invoice.id} />
        <Submit className={`btn-primary ${small}`} confirm={`${r.number}: ${invoicePaidQ(invoice.method, tenge(invoice.amount))}`}>
          Счёт оплачен
        </Submit>
      </ActionForm>
    ) : payReady(r) ? (
      // the client is waiting for the invoice (10.12.2026): it is issued in the Kaspi app, the tap tells the client and the board
      <ActionForm toast action={paymentAction} className="">
        <input type="hidden" name="id" value={r.id} />
        <input type="hidden" name="amount" value={dueOf(r)} />
        <input type="hidden" name="method" value="kaspi_invoice" />
        <input type="hidden" name="pending" value="on" />
        <Submit className={`btn-primary ${small}`} confirm={`${r.number}: счёт Kaspi на ${tenge(dueOf(r))} выставлен? Клиенту уйдёт сообщение.`}>
          Счёт выставлен
        </Submit>
      </ActionForm>
    ) : (
      <ActionForm toast action={paymentAction} className="">
        <input type="hidden" name="id" value={r.id} />
        <input type="hidden" name="amount" value={dueOf(r)} />
        <input type="hidden" name="method" value="kaspi_invoice" />
        <Submit className={`btn-primary ${small}`} confirm={`${r.number}: предоплата ${tenge(dueOf(r))} по Kaspi получена?`}>
          Оплачено {tenge(dueOf(r))}
        </Submit>
      </ActionForm>
    );
  if (r.status === "prepaid" || r.status === "ready")
    return bal > 0 ? (
      <Link href={`/orders/${r.id}`} className={`btn btn-primary ${small}`}>
        Доплата {tenge(bal)} · выдать
      </Link>
    ) : (
      <ActionForm toast action={issueAction} className="">
        <input type="hidden" name="id" value={r.id} />
        <Submit className={`btn-primary ${small}`} confirm={`Выдать ${r.number} целиком?`}>
          Выдать
        </Submit>
      </ActionForm>
    );
  return null;
}

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const all = await db.select().from(seasons).orderBy(desc(seasons.peakDate));
  const cur = await currentSeason();
  const season = all.find((s) => s.id === sp.season) ?? cur;
  if (!season)
    return (
      <p className="card">
        Сезона нет — <Link href="/settings" className="text-accent underline">создайте его в настройках</Link>.
      </p>
    );
  const q = sp.q ?? "";
  const closed = sp.closed === "1";
  const bouquets = sp.kind === "bouquets"; // only the corporate bouquets (Nikita 15.12.2026)
  const href = (p: Record<string, string>) => `/orders?${new URLSearchParams({ season: season.id, q, closed: closed ? "1" : "", kind: bouquets ? "bouquets" : "", ...p })}`;
  const ready = season.settings.ready_status_enabled;
  const [listed, invoices, inquiries] = await Promise.all([
    orderList({ seasonId: season.id, statuses: closed ? [] : BOARD, q }),
    pendingInvoices(season.id),
    // «Новый»: inquiries are of today's season, no bouquets among them
    season.id === cur?.id && !bouquets ? leads(season.id, q) : null,
  ]);
  const rows = bouquets ? listed.filter((r) => r.bouquets !== null) : listed;
  const invoiceOf = new Map(invoices.map((i) => [i.orderId, i]));
  const cols = groupBoard(rows, closed).filter((c) => c.col !== "ready" || ready || c.rows.length);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h1>Заказы (сайт + ручные)</h1>
        <Link href="/quote" className="btn btn-primary min-h-12 shrink-0 px-6 text-base font-bold">
          + Заказ
        </Link>
      </div>

      {all.length > 1 && (
        <div className="flex flex-wrap gap-3 text-sm">
          {all.map((s) => (
            <Link key={s.id} href={href({ season: s.id })} className={s.id === season.id ? "font-semibold text-accent" : "text-muted"}>
              {s.name}
            </Link>
          ))}
        </div>
      )}

      <form className="flex gap-2">
        <input type="hidden" name="season" value={season.id} />
        {closed && <input type="hidden" name="closed" value="1" />}
        {bouquets && <input type="hidden" name="kind" value="bouquets" />}
        <input name="q" defaultValue={q} type="search" placeholder="Телефон, имя, магазин, номер" aria-label="Поиск по заказам" className="input" />
        {q && (
          <Link href={href({ q: "" })} className="btn shrink-0">
            Сброс
          </Link>
        )}
      </form>

      {/* on top: under a long board it would never be found (review 09.11.2026, К24) */}
      <div className="flex flex-wrap gap-2">
        <Link href={href({ closed: closed ? "" : "1" })} className="inline-flex rounded-full border border-line bg-white px-3 py-1.5 text-sm">
          {closed ? "Скрыть отменённые" : "Показать отменённые"}
        </Link>
        <Link
          href={href({ kind: bouquets ? "" : "bouquets" })}
          className={`inline-flex rounded-full border px-3 py-1.5 text-sm ${bouquets ? "border-accent bg-accent text-white" : "border-line bg-white"}`}
        >
          Только букеты
        </Link>
      </div>

      <p className="text-xs text-muted">
        Клиент идёт слева направо: от первого сообщения до выдачи. Кнопка на карточке делает следующий шаг. Карточку заказа можно и перетащить в другую колонку — на телефоне подержите палец.
      </p>

      {/* Spec §5.4: columns side by side from lg; on the phone one row per status with a swipeable strip of cards.
          Cards drag to another status (hold on the phone); lit rows are where this card can go and say what the drop does */}
      <DragBoard ready={ready}>
      <div data-wide className="space-y-3 lg:flex lg:items-start lg:gap-3 lg:space-y-0 lg:overflow-x-auto lg:pb-2 no-scrollbar">
        {inquiries && (
          // clients, not orders: no drag; a card leaves when an order is placed or by «Не актуально» (Алиям 16.12.2026)
          <section aria-label="Новый" className="-mx-1 flex flex-col gap-1.5 rounded-2xl p-1 lg:mx-0 lg:min-w-60 lg:flex-1 lg:bg-line/40 lg:p-2">
            <header className="px-1">
              <h2 className="text-sm leading-tight">
                Новый <span className="text-xs font-normal text-muted tabular-nums">· {inquiries.length}</span>
              </h2>
              <p className="mt-0.5 text-xs text-muted">Написали в WhatsApp, заказа ещё нет: ведёт бот или менеджер. Оформят заказ — карточка уйдёт в «Заказ оформлен».</p>
            </header>
            <ul className="no-scrollbar flex min-w-0 flex-1 snap-x gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
              {inquiries.map((l) => (
                <li key={l.conversationId} className="w-56 shrink-0 snap-start lg:w-auto">
                  <div className="card flex h-full flex-col gap-2 p-3 text-sm">
                    <Link href={`/clients/${l.id}#chat`} className="block flex-1">
                      <p className="text-muted tabular-nums">{dmhm(l.at!)}</p>
                      <p className="truncate font-semibold">{who(l)}</p>
                      {l.last && <p className="line-clamp-2 text-muted">{l.last}</p>}
                      {l.mutedAt && <p className="w-fit rounded-md bg-warn-bg px-1.5 text-xs font-semibold text-warn">Бот молчит</p>}
                    </Link>
                    <Link href={`/quote?phone=${encodeURIComponent(l.phone)}`} className={`btn btn-primary ${small}`}>
                      Оформить заказ
                    </Link>
                    <ActionForm toast action={closeLeadAction} className="">
                      <input type="hidden" name="conversationId" value={l.conversationId} />
                      <Submit className={`btn ${small}`} confirm={`${who(l)}: убрать из «Новый»? Напишет снова — вернётся.`}>
                        Не актуально
                      </Submit>
                    </ActionForm>
                  </div>
                </li>
              ))}
              {!inquiries.length && <li className="py-1 text-sm text-muted">—</li>}
            </ul>
          </section>
        )}
        {cols.map((c) => (
          <section
            key={c.col}
            aria-label={COL_LABEL[c.col]}
            data-col={c.col}
            className="group -mx-1 flex flex-col gap-1.5 rounded-2xl p-1 transition-colors data-[drop]:bg-mint/60 data-[drop]:outline-2 data-[drop]:outline-dashed data-[drop]:outline-accent/50 data-[over]:bg-mint data-[over]:outline-accent lg:mx-0 lg:min-w-60 lg:flex-1 lg:bg-line/40 lg:p-2"
          >
            <header className="px-1">
              <h2 className="text-sm leading-tight">
                {COL_LABEL[c.col]}{" "}
                <span className="text-xs font-normal text-muted tabular-nums">
                  · {c.rows.length} · {c.rows.reduce((a, r) => a + r.packs, 0)} пач.
                </span>
              </h2>
              <p className="mt-0.5 text-xs text-muted group-data-[drop]:hidden">{COL_HINT[c.col]}</p>
              {c.col !== "paid" && DROP_LABEL[c.col] && <p className="mt-0.5 hidden text-xs font-semibold text-accent-dark group-data-[drop]:block">↓ {DROP_LABEL[c.col]}</p>}
            </header>
            <ul className="no-scrollbar flex min-w-0 flex-1 snap-x gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
              {c.rows.map((r) => (
                <li
                  key={r.id}
                  data-card={r.id}
                  data-status={r.status}
                  data-number={r.number}
                  data-due={dueOf(r)}
                  data-balance={balanceOf(r)}
                  data-invoice={invoiceOf.get(r.id)?.id}
                  data-invoice-amount={invoiceOf.get(r.id)?.amount}
                  data-invoice-method={invoiceOf.get(r.id)?.method}
                  className="w-56 shrink-0 snap-start select-none [-webkit-touch-callout:none] lg:w-auto lg:cursor-grab"
                >
                  <div className="card flex h-full flex-col gap-2 p-3 text-sm">
                    <Link href={`/orders/${r.id}`} className="block flex-1">
                      <div className="flex justify-between gap-2 text-muted tabular-nums">
                        <span>{r.number}</span>
                        <span>{r.bouquets ? `${r.bouquets} букет.` : `${r.packs} пач.`}</span>
                      </div>
                      <p className="truncate font-semibold">{who(r)}</p>
                      <p className="font-semibold tabular-nums">{tenge(r.total)}</p>
                      {r.bouquets && <p className="w-fit rounded-md bg-mint px-1.5 text-xs font-semibold text-accent-dark">Корпоративные букеты</p>}
                      {/* the manager's «без предоплаты» order sits in «Предоплачен» unpaid: mark it (Nikita, 14.12.2026) */}
                      {r.prepaymentPct === 0 && <p className="w-fit rounded-md bg-warn-bg px-1.5 text-xs font-semibold text-warn">Без предоплаты</p>}
                      {paidLine(r) && <p className="tabular-nums">{paidLine(r)}</p>}
                      {waiting(r) && <p className="text-muted">{waiting(r)}</p>}
                      {invoiceOf.has(r.id) && <p className="font-semibold text-warn">Ожидается оплата · {tenge(invoiceOf.get(r.id)!.amount)}</p>}
                      {payReady(r) && !invoiceOf.has(r.id) && <p className="font-semibold text-accent-dark">Клиент готов оплатить: выставьте счёт</p>}
                      {r.status === "confirmed" && r.holdUntil && <p className="font-semibold text-up">бронь: {left(r.holdUntil)}</p>}
                    </Link>
                    <NextStep r={r} invoice={invoiceOf.get(r.id)} ready={ready} />
                  </div>
                </li>
              ))}
              {!c.rows.length && <li className="py-1 text-sm text-muted">—</li>}
            </ul>
          </section>
        ))}
      </div>
      {!closed && (
        // fixed above the bottom bar, only while a card is dragged: drop here to cancel (asks for the reason)
        <section data-col="cancelled" aria-label="Отменить заказ" className="fixed inset-x-4 bottom-20 z-50 mx-auto hidden max-w-3xl rounded-2xl border-2 border-dashed border-up/50 bg-up-bg p-4 text-center text-sm font-semibold text-up shadow-lg data-[drop]:block data-[over]:border-up data-[over]:bg-up data-[over]:text-white">
          Отменить заказ
        </section>
      )}
      </DragBoard>
    </div>
  );
}
