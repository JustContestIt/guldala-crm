import { desc } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, Submit } from "@/components/ActionForm";
import { BackLink, Field } from "@/components/ui";
import { num } from "@/lib/format";
import { db } from "@/db";
import { seasons } from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { cellName, toMatrix } from "@/lib/grid";
import { currentSeason, seasonRules } from "@/services/catalog";
import { doublePrice, negotiableFrom, prepayDiscountTerms } from "@/lib/settings";
import { discountAction, saveGridAction } from "../actions";

export const metadata: Metadata = { title: "Сетка цен" };

// «Настройки → Сетка цен» (review 09.11.2026, К13: inside the season page nobody found it); ?season= for another season
export default async function PricesPage({ searchParams }: { searchParams: Promise<{ season?: string }> }) {
  await requireOwner();
  const sp = await searchParams;
  const all = await db.select().from(seasons).orderBy(desc(seasons.peakDate));
  const season = all.find((s) => s.id === sp.season) ?? (await currentSeason());
  if (!season)
    return (
      <p className="card">
        Сезона нет — <Link href="/settings" className="text-accent underline">создайте его</Link>.
      </p>
    );
  const grid = toMatrix(await seasonRules(season.id));
  const bands = [...grid.bands, null]; // + a blank one for a new «от, шт»
  const periods = [...grid.periods, null];
  const off = prepayDiscountTerms(season.settings);

  return (
    <div className="space-y-4">
      <BackLink href="/more">Настройки</BackLink>
      <h1>Сетка цен · {season.name}</h1>
      {all.length > 1 && (
        <div className="flex flex-wrap gap-3 text-sm">
          {all.map((s) => (
            <Link key={s.id} href={`/settings/prices?season=${s.id}`} className={s.id === season.id ? "font-semibold text-accent" : "text-muted"}>
              {s.name}
            </Link>
          ))}
        </div>
      )}
      <section className="card space-y-3">
        <h2>Скидка за 100 % предоплату, договорная цена и пионовидные</h2>
        <p className="text-sm text-muted">
          Цена из сетки одна для любой предоплаты. Только при 100 % и если до даты выдачи не меньше указанных дней, цена за штуку ниже на этот
          процент. 0 % — скидки нет.
        </p>
        <ActionForm action={discountAction} className="space-y-3">
          <input type="hidden" name="seasonId" value={season.id} />
          <div className="grid grid-cols-2 gap-3">
            <Field label="Скидка, %">
              <input name="discountPct" inputMode="numeric" defaultValue={off.pct} className="input" />
            </Field>
            <Field label="Дней до выдачи, не меньше">
              <input name="discountDays" inputMode="numeric" defaultValue={off.days} className="input" />
            </Field>
          </div>
          <Field label="Цена договорная от, шт">
            <input name="negotiableFrom" inputMode="numeric" defaultValue={negotiableFrom(season.settings)} className="input" />
          </Field>
          <p className="text-sm text-muted">Такой заказ сайт и бот не принимают — клиент пишет вам. 0 — без ограничения.</p>
          <Field label="Пионовидные (махровые), ₸ за штуку">
            <input name="doublePrice" inputMode="numeric" defaultValue={doublePrice(season.settings)} className="input" />
          </Field>
          <p className="text-sm text-muted">Одна цена при любом объёме заказа. 0 — пионовидные стоят как классические, по сетке ниже.</p>
          <Submit>Сохранить</Submit>
        </ActionForm>
      </section>
      <section className="card space-y-3">
        <h2>Цена за штуку, ₸</h2>
        <p className="text-sm text-muted">
          Период заказа × объём всего заказа: классические и пионовидные считаются вместе. По сетке идут классические; пионовидные — только
          если их цена выше равна 0. Цена одна для любой предоплаты. Заказ берёт цену самого большого «от, шт», до которого дотянул. Пустая
          клетка — цены нет. Пустые объём и период внизу — для новых.
        </p>
        <ActionForm action={saveGridAction} className="space-y-3">
          <input type="hidden" name="seasonId" value={season.id} />
          <fieldset className="space-y-2">
            <legend className="label">Объём заказа, от … шт</legend>
            {bands.map((b, i) => (
              <div key={i} className="flex items-center gap-2">
                <input name="bmin" inputMode="numeric" aria-label="Объём заказа от, шт" placeholder="от, шт" defaultValue={b ?? undefined} className="input w-32" />
                {b ? (
                  <label className="flex items-center gap-1 text-sm text-muted">
                    <input type="checkbox" name="delb" value={i} className="size-5" />
                    удалить
                  </label>
                ) : (
                  <span className="text-sm text-muted">новый</span>
                )}
              </div>
            ))}
          </fieldset>
          {periods.map((p, j) => (
            <fieldset key={j} className="space-y-2 rounded-xl border border-line p-3">
              <legend className="px-1 text-sm font-semibold">{p ? `Период ${j + 1}` : "Новый период"}</legend>
              <div className="grid grid-cols-2 gap-2">
                <input name="pfrom" type="date" aria-label="Период с" defaultValue={p?.from} className="input" />
                <input name="pto" type="date" aria-label="Период по" defaultValue={p?.to} className="input" />
              </div>
              <table className="w-full text-sm">
                <thead className="text-left text-muted">
                  <tr>
                    <th className="pr-2 font-normal">Объём заказа</th>
                    <th className="font-normal">Цена за штуку</th>
                  </tr>
                </thead>
                <tbody>
                  {bands.map((b, i) => (
                    <tr key={i}>
                      <td className="pr-2 text-muted">{b ? `от ${num(b)} шт` : "новый"}</td>
                      <td className="py-1 pr-2">
                        <input
                          name={cellName(j, i)}
                          inputMode="numeric"
                          aria-label={`Цена, ${b ? `от ${b} шт` : "новый объём"}`}
                          defaultValue={p && b ? grid.cells.get(cellName(j, i)) : undefined}
                          className="input min-h-10 py-1 font-semibold"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {p && (
                <label className="flex items-center gap-2 text-sm text-muted">
                  <input type="checkbox" name="delp" value={j} className="size-5" />
                  удалить период
                </label>
              )}
            </fieldset>
          ))}
          <Submit>Сохранить сетку</Submit>
        </ActionForm>
      </section>
    </div>
  );
}
