import type { Metadata } from "next";
import Link from "next/link";
import { issueAction, noShowAction } from "@/app/(main)/actions";
import { ActionForm, Submit } from "@/components/ActionForm";
import { PayForm } from "@/components/PayForm";
import { Stepper } from "@/components/Stepper";
import { Field } from "@/components/ui";
import { balanceOf } from "@/lib/board";
import type { Status } from "@/lib/calc";
import { addDays, almatyDay, dm, hhmm, prettyPhone, tenge } from "@/lib/format";
import { currentSeason } from "@/services/catalog";
import { issueList, orderList, pendingInvoices } from "@/services/orders";

export const metadata: Metadata = { title: "Выдача" };

// Spec §5.5: the gate on peak days, read outdoors — big type, few controls
export default async function IssuePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const season = await currentSeason();
  if (!season)
    return (
      <p className="card">
        Сезона нет — <Link href="/settings" className="text-accent underline">создайте его в настройках</Link>.
      </p>
    );
  const today = almatyDay(new Date());
  const q = sp.q ?? "";
  const statuses: Status[] = ["prepaid", "ready", ...(season.settings.issue_on_full_payment_allowed ? (["confirmed"] as const) : [])];
  // orders still to hand out, by their day: the counts in the calendar
  const perDay = new Map<string, number>();
  for (const r of await orderList({ seasonId: season.id, statuses, q: "" })) if (r.pickupDate) perDay.set(r.pickupDate, (perDay.get(r.pickupDate) ?? 0) + 1);
  // no day chosen: today, or — when nobody comes today — the nearest day someone does, without an extra tap
  const next = sp.date ? undefined : [...perDay.keys()].filter((d) => d >= today).sort()[0];
  const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? "") ? sp.date! : next ?? today;
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : day.slice(0, 7);
  const rows = await issueList(season.id, day, statuses, q);
  // an invoice already sent is the payment to close: a second record would pay twice
  const invoiceOf = new Map((await pendingInvoices(season.id)).map((i) => [i.orderId, i]));

  return (
    <div className="space-y-4">
      <h1>Выдача {dm(day)}</h1>
      {!sp.date && day !== today && <p className="-mt-2 text-sm text-muted">Сегодня выдач нет — показан ближайший день</p>}
      <Calendar month={month} day={day} today={today} perDay={perDay} from={season.pickupFrom} to={season.pickupTo} />
      <form className="flex gap-2">
        <input type="hidden" name="date" value={day} />
        <input name="q" defaultValue={q} type="search" inputMode="search" placeholder="Номер заказа или 4 цифры телефона" aria-label="Поиск" className="input" />
        <button className="btn">Найти</button>
      </form>

      <ul className="space-y-3">
        {rows.map((r) => {
          const bal = balanceOf(r);
          const left = r.items.filter((i) => i.issuedStems < i.qtyStems);
          const invoice = invoiceOf.get(r.id);
          return (
            <li key={r.id} className="card space-y-3">
              <Link href={`/orders/${r.id}`} className="block">
                <div className="flex items-baseline justify-between gap-2 text-xl font-extrabold tabular-nums">
                  <span>{r.number}</span>
                  <span>{hhmm(r.pickupTime)}</span>
                </div>
                <p className="font-semibold">
                  {r.company || r.name || "Без имени"} · {prettyPhone(r.phone)}
                </p>
              </Link>
              {r.bouquets && <p className="font-semibold text-accent-dark">Корпоративные букеты: {r.bouquets} шт, в каждом:</p>}
              <ul className="text-lg font-semibold">
                {r.items.map((i) => (
                  <li key={i.id}>
                    {i.substituteName ?? i.name} × {r.bouquets ? `${i.packSize} шт (всего ${i.qtyStems})` : `${i.qtyPacks} пач.`}
                    {i.issuedStems > 0 && <span className="text-base font-normal text-muted"> · выдано {i.issuedStems / i.packSize}</span>}
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <p className={`text-lg font-bold ${bal > 0 ? "text-up" : "text-accent"}`}>{bal > 0 ? `К доплате ${tenge(bal)}` : "Оплачен полностью"}</p>
                {bal > 0 && <p className="font-semibold tabular-nums text-muted">оплачено {tenge(r.paid)}</p>}
              </div>
              {(r.storageRequested || r.pickupMethod === "delivery") && (
                <p className="flex gap-2 text-sm font-semibold">
                  {r.storageRequested && <span className="rounded-full bg-mint px-2.5 py-0.5 text-accent-dark">холодильник</span>}
                  {r.pickupMethod === "delivery" && <span className="rounded-full bg-warn-bg px-2.5 py-0.5 text-warn">доставка</span>}
                </p>
              )}
              <div className="flex flex-wrap items-start gap-2">
                {/* nothing is handed out with a debt (Nikita 17.12.2026): the payment window first, then «Выдать» */}
                {bal > 0 ? (
                  invoice ? (
                    <PayForm orderId={r.id} amount={invoice.amount} invoice={invoice} label={`Счёт ${tenge(invoice.amount)} оплачен`} title={`${r.number}: счёт оплачен`} className="btn-primary" />
                  ) : (
                    <PayForm orderId={r.id} amount={bal} label={`Остаток ${tenge(bal)} получен`} title={`${r.number}: оплата остатка`} className="btn-primary" />
                  )
                ) : (
                  <ActionForm toast action={issueAction} className="">
                    <input type="hidden" name="id" value={r.id} />
                    <Submit confirm={`Выдать ${r.number} целиком?`}>Выдать заказ</Submit>
                  </ActionForm>
                )}
                <ActionForm toast action={noShowAction}>
                  <input type="hidden" name="id" value={r.id} />
                  <input type="hidden" name="day" value={day} />
                  <Submit
                    className=""
                    confirm={`Клиент не приехал: отменить ${r.number}? Цветы вернутся на склад${r.paid > 0 ? `, внесённые ${tenge(r.paid)} остаются у вас` : ""}.`}
                  >
                    Отменить заказ
                  </Submit>
                </ActionForm>
              </div>
              {r.status !== "confirmed" && bal <= 0 && (
                <details>
                  <summary className="btn">Частичная отгрузка</summary>
                  <ActionForm toast action={issueAction} className="mt-2 space-y-2">
                    <input type="hidden" name="id" value={r.id} />
                    <input type="hidden" name="partial" value="1" />
                    {left.map((i) => (
                      <Field key={i.id} label={`${i.substituteName ?? i.name}: выдать сейчас, ${r.bouquets ? "на букетов" : "пач."} (осталось ${(i.qtyStems - i.issuedStems) / i.packSize})`}>
                        <Stepper name={`packs:${i.id}`} max={(i.qtyStems - i.issuedStems) / i.packSize} label={`${i.substituteName ?? i.name}, выдать ${r.bouquets ? "на букетов" : "пачек"}`} />
                      </Field>
                    ))}
                    <Submit>Записать выдачу</Submit>
                  </ActionForm>
                </details>
              )}
            </li>
          );
        })}
        {!rows.length && <li className="card text-center text-muted">На {dm(day)} выдач нет</li>}
      </ul>

      {/* the evening check against the storekeeper's copies of the waybills (Алиям 17.12.2026) */}
      <section className="card space-y-3">
        <h2>Реестр выданных заказов</h2>
        <p className="text-sm text-muted">По дню, когда заказ фактически выдан. Накладная, клиент, телефон и сумма; внизу число накладных и общая сумма. За один день — одна и та же дата в обоих полях.</p>
        <form action="/issue/register" target="_blank" className="grid grid-cols-2 gap-3">
          <input type="hidden" name="t" value={new Date().getTime()} />
          <Field label="С">
            <input type="date" name="from" defaultValue={today} className="input" required />
          </Field>
          <Field label="По">
            <input type="date" name="to" defaultValue={today} className="input" required />
          </Field>
          <button name="format" value="pdf" className="btn btn-primary">
            PDF — распечатать
          </button>
          <button name="format" value="xlsx" className="btn">
            Excel
          </button>
        </form>
      </section>
    </div>
  );
}

const MONTHS = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const shiftMonth = (m: string, n: number) => {
  const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

// A month to pick the day from, instead of a long strip of dates (Алиям 17.12.2026): the number on a day is how many
// orders are still to hand out then; days outside the season's pickup window are pale
function Calendar({ month, day, today, perDay, from, to }: { month: string; day: string; today: string; perDay: Map<string, number>; from: string; to: string }) {
  const first = `${month}-01`;
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday first
  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const cells = [...Array<null>(lead).fill(null), ...Array.from({ length: days }, (_, i) => addDays(first, i))];
  const nav = "btn min-h-9 px-3";
  return (
    <section className="card space-y-2 p-3" aria-label="Календарь выдачи">
      <div className="flex items-center justify-between gap-2">
        <Link href={`/issue?month=${shiftMonth(month, -1)}&date=${day}`} className={nav} aria-label="Предыдущий месяц">
          ‹
        </Link>
        <h2 className="text-base">
          {MONTHS[Number(month.slice(5, 7)) - 1]} {month.slice(0, 4)}
        </h2>
        <Link href={`/issue?month=${shiftMonth(month, 1)}&date=${day}`} className={nav} aria-label="Следующий месяц">
          ›
        </Link>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center">
        {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((w) => (
          <span key={w} className="text-xs text-muted">
            {w}
          </span>
        ))}
        {cells.map((d, i) =>
          d ? (
            <Link
              key={d}
              href={`/issue?date=${d}`}
              aria-current={d === day ? "date" : undefined}
              className={`flex min-h-12 flex-col items-center justify-center rounded-xl border tabular-nums ${
                d === day ? "border-accent bg-accent text-white" : d === today ? "border-accent bg-white" : "border-line bg-white"
              } ${d < from || d > to ? "opacity-50" : ""}`}
            >
              <span className="font-semibold">{Number(d.slice(8))}</span>
              {perDay.get(d) ? <span className={`text-[11px] leading-none font-bold ${d === day ? "" : "text-up"}`}>{perDay.get(d)} зак.</span> : null}
            </Link>
          ) : (
            <span key={`_${i}`} />
          ),
        )}
      </div>
    </section>
  );
}
