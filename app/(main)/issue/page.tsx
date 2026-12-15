import type { Metadata } from "next";
import Link from "next/link";
import { issueAction, noShowAction } from "@/app/(main)/actions";
import { ActionForm, Submit } from "@/components/ActionForm";
import { Stepper } from "@/components/Stepper";
import { Field } from "@/components/ui";
import { balanceOf } from "@/lib/board";
import type { Status } from "@/lib/calc";
import { addDays, almatyDay, dm, hhmm, prettyPhone, tenge } from "@/lib/format";
import { currentSeason } from "@/services/catalog";
import { issueList, orderList } from "@/services/orders";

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
  // no day chosen: today, or — when nobody comes today — the nearest day someone does, without an extra tap
  const next = sp.date
    ? undefined
    : (await orderList({ seasonId: season.id, statuses, q: "" }))
        .map((r) => r.pickupDate)
        .filter((d): d is string => !!d && d >= today)
        .sort()[0];
  const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? "") ? sp.date! : next ?? today;
  const rows = await issueList(season.id, day, statuses, q);
  const days: string[] = [];
  // from today on: the window may open months before the peak, and the days already gone would push today off screen
  for (let d = season.pickupFrom > today ? season.pickupFrom : today; d <= season.pickupTo; d = addDays(d, 1)) days.push(d);
  if (!days.includes(today)) days.unshift(today);

  return (
    <div className="space-y-4">
      <h1>Выдача {dm(day)}</h1>
      {!sp.date && day !== today && <p className="-mt-2 text-sm text-muted">Сегодня выдач нет — показан ближайший день</p>}
      <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
        {days.map((d) => (
          <Link
            key={d}
            href={`/issue?date=${d}`}
            className={`shrink-0 rounded-full border px-3 py-1.5 font-semibold tabular-nums ${d === day ? "border-accent bg-accent text-white" : "border-line bg-white"}`}
          >
            {d === today ? "сегодня" : dm(d)}
          </Link>
        ))}
      </div>
      <form className="flex gap-2">
        <input type="hidden" name="date" value={day} />
        <input name="q" defaultValue={q} type="search" inputMode="search" placeholder="Номер заказа или 4 цифры телефона" aria-label="Поиск" className="input" />
        <button className="btn">Найти</button>
      </form>

      <ul className="space-y-3">
        {rows.map((r) => {
          const bal = balanceOf(r);
          const left = r.items.filter((i) => i.issuedStems < i.qtyStems);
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
                <ActionForm toast action={issueAction} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="id" value={r.id} />
                  {bal > 0 ? (
                    <>
                      <Submit name="method" value="cash" confirm={`Принять оплату ${tenge(bal)} наличными и выдать ${r.number}?`}>
                        Наличными
                      </Submit>
                      <Submit name="method" value="kaspi_invoice" className="" confirm={`Принять оплату ${tenge(bal)} по Kaspi и выдать ${r.number}?`}>
                        Kaspi
                      </Submit>
                    </>
                  ) : (
                    <Submit confirm={`Выдать ${r.number} целиком?`}>Выдать заказ</Submit>
                  )}
                </ActionForm>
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
              {r.status !== "confirmed" && (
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
    </div>
  );
}
