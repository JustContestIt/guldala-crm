import { desc } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { closeLeadAction, issueAction, paymentAction, statusAction } from "@/app/(main)/actions";
import { ActionForm, Submit } from "@/components/ActionForm";
import { DragBoard } from "@/components/DragBoard";
import { PayForm } from "@/components/PayForm";
import { ScrollTop } from "@/components/ScrollTop";
import { db } from "@/db";
import { seasons } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { balanceOf, COL_HINT, COL_LABEL, colOf, dueOf, groupBoard, left, paidLine, payReady, waiting, type Col } from "@/lib/board";
import { dm, dmhm, hhmm, prettyPhone, tenge } from "@/lib/format";
import { DROP_LABEL } from "@/lib/status";
import { currentSeason } from "@/services/catalog";
import { leads } from "@/services/messages";
import { orderList, pendingInvoices, type OrderListRow } from "@/services/orders";

export const metadata: Metadata = { title: "Заказы (сайт + ручные)" };

const who = (r: { company: string | null; name: string; phone?: string }) => r.company || r.name || (r.phone ? prettyPhone(r.phone) : "—");
const small = "min-h-9 w-full text-xs";

// The one next step of a card, a tap away from the board; anything else is on the order card
function NextStep({ r, invoice, ready }: { r: OrderListRow; invoice?: { id: string; amount: number; method: string }; ready: boolean }) {
  const bal = balanceOf(r);
  const btn = `btn-primary ${small}`;
  if (r.status === "new" || r.status === "expired")
    return (
      <ActionForm toast action={statusAction} className="">
        <input type="hidden" name="id" value={r.id} />
        <input type="hidden" name="op" value={r.status === "new" ? "confirm" : "resume"} />
        <Submit className={btn}>{r.status === "new" ? "Подтвердить" : "Возобновить"}</Submit>
      </ActionForm>
    );
  if (r.status === "confirmed")
    // an invoice already sent is the payment to close — a second record would pay twice
    return invoice ? (
      <PayForm orderId={r.id} amount={invoice.amount} invoice={invoice} label="Счёт оплачен" title={`${r.number}: счёт оплачен`} className={btn} />
    ) : payReady(r) ? (
      // the client is waiting for the invoice (10.12.2026): it is issued in the Kaspi app, the tap tells the client and the board
      <ActionForm toast action={paymentAction} className="">
        <input type="hidden" name="id" value={r.id} />
        <input type="hidden" name="amount" value={dueOf(r)} />
        <input type="hidden" name="method" value="kaspi_invoice" />
        <input type="hidden" name="pending" value="on" />
        <Submit className={btn} confirm={`${r.number}: счёт Kaspi на ${tenge(dueOf(r))} выставлен? Клиенту уйдёт сообщение.`}>
          Счёт выставлен
        </Submit>
      </ActionForm>
    ) : (
      <PayForm orderId={r.id} amount={dueOf(r)} label={`Оплачено ${tenge(dueOf(r))}`} title={`${r.number}: оплата`} className={btn} />
    );
  // the balance is paid before the waybill (Алиям 17.12.2026): «На выдаче» only from «Полностью оплачен»
  if (r.status === "prepaid" && bal > 0)
    return <PayForm orderId={r.id} amount={bal} label={`Остаток ${tenge(bal)} получен`} title={`${r.number}: оплата остатка`} className={btn} />;
  if (r.status === "prepaid" && ready)
    // the client came for it: nothing is packed ahead, the waybill goes to the warehouse
    return (
      <ActionForm toast action={statusAction} className="">
        <input type="hidden" name="id" value={r.id} />
        <input type="hidden" name="op" value="ready" />
        <Submit className={btn}>Клиент приехал — на выдачу</Submit>
      </ActionForm>
    );
  if (r.status === "prepaid" || r.status === "ready")
    return bal > 0 ? (
      // only an order moved to «На выдаче» before 17.12.2026 can still owe here
      <Link href={`/orders/${r.id}`} className={`btn btn-primary ${small}`}>
        Доплата {tenge(bal)} · выдать
      </Link>
    ) : (
      <ActionForm toast action={issueAction} className="">
        <input type="hidden" name="id" value={r.id} />
        <Submit className={btn} confirm={`Выдать ${r.number} целиком?`}>
          Выдать
        </Submit>
      </ActionForm>
    );
  return null;
}

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const owner = (await requireUser()).role === "owner";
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
  const bouquets = sp.kind === "bouquets"; // only the corporate bouquets (Nikita 15.12.2026)
  // «Excel» of a column (Алиям 17.12.2026): its clients with names and phones, owner only as the client base's «Выгрузить»
  const excel = (col: string) => `/orders/export?${new URLSearchParams({ season: season.id, q, kind: bouquets ? "bouquets" : "", col })}`;
  const list = sp.view === "list"; // the same orders as a table (Nikita 17.12.2026)
  const href = (p: Record<string, string>) => `/orders?${new URLSearchParams({ season: season.id, q, kind: bouquets ? "bouquets" : "", view: list ? "list" : "", ...p })}`;
  const ready = season.settings.ready_status_enabled;
  const [listed, invoices, inquiries] = await Promise.all([
    orderList({ seasonId: season.id, statuses: [], q }), // every status: «Отменён» is always on the board (Алиям 17.12.2026)
    pendingInvoices(season.id),
    // «Новый»: inquiries are of today's season, no bouquets among them
    season.id === cur?.id && !bouquets ? leads(season.id, q) : null,
  ]);
  const rows = bouquets ? listed.filter((r) => r.bouquets !== null) : listed;
  const invoiceOf = new Map(invoices.map((i) => [i.orderId, i]));
  const cols = groupBoard(rows).filter((c) => c.col !== "ready" || ready || c.all.length);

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
        {bouquets && <input type="hidden" name="kind" value="bouquets" />}
        {list && <input type="hidden" name="view" value="list" />}
        <input name="q" defaultValue={q} type="search" placeholder="Телефон, имя, магазин, номер" aria-label="Поиск по заказам" className="input" />
        {q && (
          <Link href={href({ q: "" })} className="btn shrink-0">
            Сброс
          </Link>
        )}
      </form>

      {/* on top: under a long board it would never be found (review 09.11.2026, К24) */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-full border border-line bg-white p-0.5 text-sm">
          {[
            ["", "Доска"],
            ["list", "Список"],
          ].map(([v, label]) => (
            <Link key={v} href={href({ view: v })} aria-current={(v === "list") === list ? "page" : undefined} className={`rounded-full px-3 py-1 ${(v === "list") === list ? "bg-accent text-white" : ""}`}>
              {label}
            </Link>
          ))}
        </div>
        <Link
          href={href({ kind: bouquets ? "" : "bouquets" })}
          className={`inline-flex rounded-full border px-3 py-1.5 text-sm ${bouquets ? "border-accent bg-accent text-white" : "border-line bg-white"}`}
        >
          Только букеты
        </Link>
      </div>

      {list ? (
        <OrderTable rows={rows} stage={sp.stage ?? ""} sort={sp.sort ?? ""} href={href} excel={owner ? excel : null} />
      ) : (
      <>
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
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-sm leading-tight">
                  Новый <span className="text-xs font-normal text-muted tabular-nums">· {inquiries.length}</span>
                </h2>
                {owner && inquiries.length > 0 && <Excel href={excel("lead")} />}
              </div>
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
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-sm leading-tight">
                  {COL_LABEL[c.col]}{" "}
                  <span className="text-xs font-normal text-muted tabular-nums">
                    · {c.all.length} · {c.all.reduce((a, r) => a + r.packs, 0)} пач.
                  </span>
                </h2>
                {owner && c.all.length > 0 && <Excel href={excel(c.col)} />}
              </div>
              <p className="mt-0.5 text-xs text-muted group-data-[drop]:hidden">{COL_HINT[c.col]}</p>
              <p className="mt-0.5 hidden text-xs font-semibold text-accent-dark group-data-[drop]:block">↓ {c.col === "paid" ? "Отпустите — остаток получен" : DROP_LABEL[c.col]}</p>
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
            {c.all.length > c.rows.length && (
              <p className="px-1 text-xs text-muted">
                Показаны последние {c.rows.length} из {c.all.length}: остальные — через поиск{owner ? " или Excel" : ""}.
              </p>
            )}
          </section>
        ))}
      </div>
      {/* fixed above the bottom bar, only while a card is dragged: drop here to cancel (asks for the reason); on a phone the
          «Отменён» row is far down the page */}
      <section data-col="cancelled" aria-label="Отменить заказ" className="fixed inset-x-4 bottom-20 z-50 mx-auto hidden max-w-3xl rounded-2xl border-2 border-dashed border-up/50 bg-up-bg p-4 text-center text-sm font-semibold text-up shadow-lg data-[drop]:block data-[over]:border-up data-[over]:bg-up data-[over]:text-white">
        Отменить заказ
      </section>
      </DragBoard>
      </>
      )}
      <ScrollTop />
    </div>
  );
}

const Excel = ({ href }: { href: string }) => (
  <a href={href} download className="shrink-0 text-xs font-semibold text-accent underline" title="Выгрузить клиентов этой колонки в Excel">
    Excel
  </a>
);

// «Список»: every order of the season in one table (Nikita 17.12.2026); a stage chip filters, a header sorts
type Sort = "created" | "pickup" | "total" | "balance";
const SORTS: Record<Sort, { label: string; cmp: (a: OrderListRow, b: OrderListRow) => number }> = {
  created: { label: "Создан", cmp: (a, b) => +b.createdAt - +a.createdAt },
  pickup: { label: "Выдача", cmp: (a, b) => (a.pickupDate ?? "9").localeCompare(b.pickupDate ?? "9") || (a.pickupTime ?? "9").localeCompare(b.pickupTime ?? "9") },
  total: { label: "Сумма", cmp: (a, b) => b.total - a.total },
  balance: { label: "Остаток", cmp: (a, b) => balanceOf(b) - balanceOf(a) },
};
const STAGES: Col[] = ["new", "confirmed", "prepaid", "paid", "ready", "issued", "cancelled"];
const dead = (r: OrderListRow) => colOf(r) === "cancelled";

function OrderTable({ rows, stage, sort, href, excel }: { rows: OrderListRow[]; stage: string; sort: string; href: (p: Record<string, string>) => string; excel: ((col: string) => string) | null }) {
  const st = STAGES.find((c) => c === stage);
  const key: Sort = sort in SORTS ? (sort as Sort) : "created";
  const shown = rows.filter((r) => !st || colOf(r) === st).sort(SORTS[key].cmp);
  const live = shown.filter((r) => !dead(r)); // the sums leave out cancelled orders
  const chip = (on: boolean) => `inline-flex rounded-full border px-3 py-1 text-sm ${on ? "border-accent bg-accent text-white" : "border-line bg-white"}`;
  const th = "sticky top-0 z-10 border-b border-line bg-surface px-2 py-2 text-left text-xs font-semibold whitespace-nowrap text-muted";
  const num = "px-2 py-2 text-right tabular-nums whitespace-nowrap";
  const sortTh = (k: Sort, right = false) => (
    <th className={`${th} ${right ? "text-right" : ""}`} aria-sort={k === key ? "descending" : undefined}>
      <Link href={href({ stage, sort: k })} className={k === key ? "text-ink" : "underline decoration-dotted underline-offset-2"}>
        {SORTS[k].label}
        {k === key ? " ↓" : ""}
      </Link>
    </th>
  );
  return (
    // data-wide: the table takes the whole width of a laptop, as the board does
    <div data-wide className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Link href={href({ sort })} className={chip(!st)}>
          Все · {rows.length}
        </Link>
        {STAGES.map((c) => {
          const n = rows.filter((r) => colOf(r) === c).length;
          return n ? (
            <Link key={c} href={href({ stage: c, sort })} className={chip(c === st)}>
              {COL_LABEL[c]} · {n}
            </Link>
          ) : null;
        })}
        {st && excel && <Excel href={excel(st)} />}
      </div>
      <p className="text-xs text-muted">Переписки без заказа («Новый») — на доске. Номер заказа открывает его карточку.</p>
      <div className="-mx-4 overflow-x-auto px-4 lg:overflow-visible">
        <table className="w-full min-w-[60rem] border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th className={th}>Номер</th>
              <th className={th}>Клиент</th>
              <th className={th}>Телефон</th>
              <th className={th}>Этап</th>
              <th className={`${th} text-right`}>Пачек</th>
              {sortTh("total", true)}
              <th className={`${th} text-right`}>Оплачено</th>
              {sortTh("balance", true)}
              {sortTh("pickup")}
              {sortTh("created")}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className={`hover:bg-mint/60 ${dead(r) ? "text-muted" : ""}`}>
                <td className="border-b border-line px-2 py-2 whitespace-nowrap">
                  <Link href={`/orders/${r.id}`} className="font-semibold text-accent tabular-nums hover:underline">
                    {r.number}
                  </Link>
                </td>
                <td className="max-w-64 border-b border-line px-2 py-2">
                  <span className="block truncate font-semibold">{r.company || r.name || "—"}</span>
                  {r.company && r.name && <span className="block truncate text-xs text-muted">{r.name}</span>}
                </td>
                <td className="border-b border-line px-2 py-2 whitespace-nowrap tabular-nums">{prettyPhone(r.phone)}</td>
                <td className="border-b border-line px-2 py-2 whitespace-nowrap">{COL_LABEL[colOf(r)]}</td>
                <td className={`${num} border-b border-line`}>{r.bouquets ? `${r.bouquets} букет.` : r.packs}</td>
                <td className={`${num} border-b border-line font-semibold`}>{tenge(r.total)}</td>
                <td className={`${num} border-b border-line`}>{r.paid ? tenge(r.paid) : "—"}</td>
                <td className={`${num} border-b border-line`}>{!dead(r) && balanceOf(r) ? tenge(balanceOf(r)) : "—"}</td>
                <td className="border-b border-line px-2 py-2 whitespace-nowrap tabular-nums">{r.pickupDate ? `${dm(r.pickupDate)} ${hhmm(r.pickupTime)}` : "—"}</td>
                <td className="border-b border-line px-2 py-2 whitespace-nowrap text-muted tabular-nums">{dmhm(r.createdAt)}</td>
              </tr>
            ))}
            {!shown.length && (
              <tr>
                <td colSpan={10} className="px-2 py-6 text-center text-muted">
                  Заказов нет
                </td>
              </tr>
            )}
          </tbody>
          {live.length > 0 && (
            <tfoot>
              <tr className="font-semibold">
                <td colSpan={4} className="px-2 py-2">
                  Итого{live.length === shown.length ? "" : " без отменённых"} · {live.length} зак.
                </td>
                <td className={num}>{live.reduce((a, r) => a + r.packs, 0)}</td>
                <td className={num}>{tenge(live.reduce((a, r) => a + r.total, 0))}</td>
                <td className={num}>{tenge(live.reduce((a, r) => a + r.paid, 0))}</td>
                <td className={num}>{tenge(live.reduce((a, r) => a + balanceOf(r), 0))}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
