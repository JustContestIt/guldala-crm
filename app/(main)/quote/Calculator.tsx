"use client";

import { useState } from "react";
import { createOrderAction } from "@/app/(main)/actions";
import { ActionForm, Submit } from "@/components/ActionForm";
import { LinesEditor } from "@/components/LinesEditor";
import { Field } from "@/components/ui";
import type { Rule } from "@/lib/calc";
import { dm, normalizePhone, num, tenge } from "@/lib/format";
import { computeQuote, type LineState, type ProductOpt } from "@/lib/quote";
import { balanceDue, hoursFor, negotiableFrom, pctOptions, prepayDiscountTerms, whiteOver, type SeasonSettings } from "@/lib/settings";

type Client = { phone: string; name: string; company: string | null; email: string | null; clientType: string };

// «Вручную»: the price as Tatiana types, then one of the three ways to book it (review 09.11.2026, К28).
// Controlled only where the screen reacts while typing: phone → known client, lines / % / date → price and hours
export function Calculator(p: {
  products: ProductOpt[];
  rules: Rule[];
  settings: SeasonSettings;
  today: string;
  pickupFrom: string;
  pickupTo: string;
  clients: Client[];
  types: Record<string, string>; // CLIENT_TYPES: «Цветочный магазин»…
  phone: string;
}) {
  const s = p.settings;
  const [lines, setLines] = useState<LineState[]>([{ key: "classic", packs: Math.ceil(s.min_order_stems / s.pack_size) }]);
  const [pct, setPct] = useState(s.prepayment_min_pct);
  const [date, setDate] = useState("");
  const [pay, setPay] = useState<"paid" | "invoice">("paid");
  const [c, setC] = useState(() => ({ phone: p.phone, name: "", company: "", email: "", clientType: "flower_shop", ...fill(p.clients, p.phone) }));
  const [find, setFind] = useState("");
  const [legal, setLegal] = useState(false); // «физ. лицо» by default, as on the site (call 14.12.2026)
  const [kaspiOther, setKaspiOther] = useState(false);
  const [kaspi, setKaspi] = useState("");
  const known = p.clients.some((x) => x.phone === normalizePhone(c.phone));
  const onPhone = (phone: string) => setC((x) => ({ ...x, phone, ...fill(p.clients, phone, x) }));
  const q = computeQuote({ ...p, lines, pct, date: date || null });
  const due = balanceDue(s);
  // the client from the base by name, company or any part of the number (call 14.12.2026): a tap fills the card
  const f = find.trim().toLowerCase();
  const digits = f.replace(/\D/g, "");
  const hits =
    f.length < 2
      ? []
      : p.clients.filter((x) => `${x.name} ${x.company ?? ""}`.toLowerCase().includes(f) || (digits.length >= 3 && x.phone.includes(digits))).slice(0, 6);
  const pick = (x: Client) => {
    setC({ phone: x.phone, name: x.name, company: x.company ?? "", email: x.email ?? "", clientType: x.clientType });
    setFind("");
  };

  // what is typed is checked while typing, as on the site (call 14.12.2026, photo 3): a wrong number can't make an order
  const phoneBad = !normalizePhone(c.phone);
  const kaspiBad = kaspiOther && !normalizePhone(kaspi);
  const warnings = [
    ...q.problems,
    ...(q.priced.missing ? ["Нет цены на сегодня — проверьте сетку"] : []),
    ...q.shortages,
    ...(phoneBad ? ["Телефон клиента: +7 и 10 цифр, например +7 777 123 45 67"] : []),
    ...(kaspiBad ? ["Номер для счёта Kaspi: +7 и 10 цифр"] : []),
    ...(legal && !c.company.trim() ? ["Юр. лицо: укажите название компании"] : []),
  ];
  const ready = q.allColored && !warnings.length;
  // the site and the bot are refused past it; the manager decides herself, so only a note
  const white = q.allColored && whiteOver(q.rows.map((r) => ({ color: p.products.find((x) => x.id === r.productId)?.color ?? null, ...r })), s);

  return (
    // grid gap, not space-y: the blocks sit inside the display:contents wrapper below, which space-y doesn't reach
    <ActionForm action={createOrderAction} className="grid gap-4">
      {/* Enter in a field would press the first button and book a hold nobody chose */}
      <div className="contents" onKeyDown={(e) => e.key === "Enter" && e.target instanceof HTMLInputElement && e.preventDefault()}>
        <input type="hidden" name="lines" value={q.rows.map((r) => `${r.productId}:${r.qtyPacks}`).join(",")} />
        <input type="hidden" name="pct" value={pct} />

        <section className="card space-y-3">
          <div>
            <Field label="Клиент из базы: имя, магазин или номер">
              <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Найти клиента" autoComplete="off" className="input" />
            </Field>
            {hits.length > 0 && (
              <ul className="mt-1 divide-y divide-line overflow-hidden rounded-xl border border-line">
                {hits.map((x) => (
                  <li key={x.phone}>
                    <button type="button" onClick={() => pick(x)} className="block min-h-11 w-full px-3 py-2 text-left hover:bg-mint">
                      <b>{x.name || "Без имени"}</b>
                      {x.company && <span className="text-muted"> · {x.company}</span>}
                      <span className="block text-sm text-muted tabular-nums">{x.phone}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {f.length >= 2 && !hits.length && <p className="mt-1 text-sm text-muted">Не нашли — заполните клиента ниже, он сохранится в базе.</p>}
          </div>
          <Field label="Телефон клиента (WhatsApp)">
            <input
              name="phone"
              type="tel"
              inputMode="tel"
              autoComplete="off"
              maxLength={18}
              value={c.phone}
              onChange={(e) => onPhone(e.target.value.replace(/[^\d+\s()-]/g, ""))}
              placeholder="+7 777 000 00 00"
              aria-invalid={!!c.phone && phoneBad}
              className={`input ${c.phone && phoneBad ? "border-up bg-up-bg" : ""}`}
              required
            />
          </Field>
          {c.phone && phoneBad && <p className="text-sm text-up">Номер: +7 и 10 цифр, например +7 777 123 45 67</p>}
          {known && <p className="text-sm text-accent">Клиент уже есть в базе</p>}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Имя">
              <input name="name" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} className="input" />
            </Field>
            <Field label={legal ? "Компания (для счёта)" : "Магазин / компания"}>
              <input name="company" value={c.company} onChange={(e) => setC({ ...c, company: e.target.value })} className="input" />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Тип клиента">
              <select name="clientType" value={c.clientType} onChange={(e) => setC({ ...c, clientType: e.target.value })} className="input">
                {Object.entries(p.types).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Почта, если есть">
              <input name="email" type="email" inputMode="email" value={c.email} onChange={(e) => setC({ ...c, email: e.target.value })} className="input" />
            </Field>
          </div>
          <div className="flex flex-wrap gap-x-5" role="radiogroup" aria-label="Оформление">
            {(
              [
                [false, "Физ. лицо"],
                [true, "Юр. лицо (ИП, ТОО)"],
              ] as const
            ).map(([v, label]) => (
              <label key={label} className="flex min-h-11 items-center gap-2">
                <input type="radio" name="legal" value={v ? "legal" : "person"} checked={legal === v} onChange={() => setLegal(v)} className="size-5" />
                {label}
              </label>
            ))}
          </div>
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" checked={!kaspiOther} onChange={(e) => setKaspiOther(!e.target.checked)} className="size-5" />
            Счёт Kaspi — на этот же номер
          </label>
          {kaspiOther && (
            <Field label="Номер для счёта Kaspi">
              <input
                name="kaspiPhone"
                type="tel"
                inputMode="tel"
                maxLength={18}
                value={kaspi}
                onChange={(e) => setKaspi(e.target.value.replace(/[^\d+\s()-]/g, ""))}
                placeholder="+7 777 000 00 00"
                className={`input ${kaspi && kaspiBad ? "border-up bg-up-bg" : ""}`}
              />
            </Field>
          )}
        </section>

        <LinesEditor lines={lines} onChange={setLines} products={p.products} allowAny prices={q.prices} />

        <section className="card space-y-3">
          <div>
            <span className="label">Предоплата</span>
            {/* «Без предоплаты» on a row of its own: the percents keep their width on a phone */}
            <div className="grid grid-cols-7 gap-1" role="group" aria-label="Предоплата">
              {pctOptions(s).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setPct(v)}
                  aria-pressed={v === pct}
                  className={`btn min-h-10 min-w-0 px-0 text-xs ${v === 0 ? "col-span-7" : ""} ${v === pct ? "btn-primary" : ""}`}
                >
                  {v ? `${v}%` : "Без предоплаты"}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Дата выдачи">
              <input name="pickupDate" type="date" value={date} min={p.pickupFrom} max={p.pickupTo} onChange={(e) => setDate(e.target.value)} className="input" />
            </Field>
            <Field label={`Время (${hoursFor(s, date || null)})`}>
              <input name="pickupTime" type="time" className="input" />
            </Field>
          </div>
          <details className="text-sm">
            <summary className="cursor-pointer py-1 text-accent">Вывоз, откуда заказ, комментарии</summary>
            <div className="space-y-3 pt-2">
              <div className="flex flex-wrap gap-4">
                {[
                  ["self_pickup", "Самовывоз"],
                  ["delivery", "Доставка"],
                ].map(([v, label]) => (
                  <label key={v} className="flex items-center gap-2">
                    <input type="radio" name="pickupMethod" value={v} defaultChecked={v === "self_pickup"} className="size-5" />
                    {label}
                  </label>
                ))}
              </div>
              <Field label="Откуда заказ">
                <select name="channel" className="input">
                  <option value="whatsapp">WhatsApp</option>
                  <option value="instagram">Instagram</option>
                  <option value="telegram">Telegram</option>
                  <option value="phone">Звонок</option>
                  <option value="in_person">Лично</option>
                </select>
              </Field>
              <Field label="Комментарий клиента">
                <textarea name="commentClient" rows={2} className="input" />
              </Field>
              <Field label="Внутренний комментарий (клиент не видит)">
                <textarea name="commentInternal" rows={2} className="input" />
              </Field>
            </div>
          </details>
        </section>

        {/* the prepayment and the rest are what the client asks about: big, apart from each other (review 09.11.2026, К26) */}
        <div className="card space-y-2">
          {q.discount.amount > 0 && (
            <div className="flex items-baseline justify-between gap-3 px-3 text-accent-dark">
              <span className="font-semibold">Скидка {q.discount.pct}% за 100% предоплату</span>
              <span className="font-bold tabular-nums">−{tenge(q.discount.amount)}</span>
            </div>
          )}
          <div className="flex items-baseline justify-between gap-3 px-3">
            <span className="text-xl font-extrabold">Итого</span>
            <span className="text-3xl font-extrabold tabular-nums">{tenge(q.total)}</span>
          </div>
          {pct > 0 && (
            <div className="flex items-baseline justify-between gap-3 rounded-xl bg-mint px-3 py-2 text-accent-dark">
              <span className="text-lg font-semibold">Предоплата {pct}%</span>
              <span className="text-2xl font-extrabold tabular-nums">{tenge(q.prepayment)}</span>
            </div>
          )}
          <div className="flex items-baseline justify-between gap-3 px-3">
            {/* «вторая часть оплаты вносится до 15 февраля, не позже» (call 14.12.2026): the day from the season's settings */}
            <span className="text-lg font-semibold">
              {pct ? "Остаток оплаты" : "Оплата"} {due ? `до ${dm(due)}` : "при выдаче"}
            </span>
            <span className="text-xl font-bold tabular-nums">{tenge(q.total - q.prepayment)}</span>
          </div>
          {q.priced.validUntil && <p className="px-3 font-semibold">Цена действует до {dm(q.priced.validUntil)}</p>}
          {q.negotiable && (
            <p className="px-3 text-sm text-warn">
              От {num(negotiableFrom(s))} шт цена договорная: здесь цена по сетке, договорённую дайте скидкой на карточке заказа: 1, 2, 5, 10 % или своей суммой.
            </p>
          )}
          {pct === 100 && !q.discount.pct && prepayDiscountTerms(s).pct > 0 && (
            <p className="px-3 text-sm text-muted">
              Скидка {prepayDiscountTerms(s).pct}% за 100% предоплату — когда до даты выдачи {prepayDiscountTerms(s).days} дней и больше.
            </p>
          )}
        </div>

        {white && <p className="rounded-xl bg-warn-bg p-3 text-sm text-warn">{white}. Сайт и бот такой заказ не примут; вы можете оформить его сами.</p>}

        {warnings.length > 0 && (
          <ul className="space-y-1 rounded-xl bg-warn-bg p-3 text-sm text-warn">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}

        {!q.allColored ? (
          <p className="text-center text-sm text-muted">Чтобы оформить заказ, выберите цвет в каждой строке</p>
        ) : (
          <div className={`space-y-3 ${ready ? "" : "pointer-events-none opacity-50"}`}>
            {pct === 0 ? (
              <section className="card space-y-2">
                <h2>Без предоплаты</h2>
                <p className="text-sm text-muted">
                  Цветы отложены, бронь не снимется сама: заказ сразу встанет в «Предоплачен». Оплата {tenge(q.total)} — {due ? `до ${dm(due)}` : "при выдаче"}.
                </p>
                <Submit name="start" value="hold" className="btn-primary w-full">
                  Создать заказ
                </Submit>
              </section>
            ) : (
              <>
                <section className="card space-y-2">
                  <h2>Бронь без предоплаты</h2>
                  <p className="text-sm text-muted">
                    Цветы отложены на {s.hold_days} дн.{s.price_lock_on === "confirmed" && ", цена по сетке сегодняшнего дня держится всю бронь при любом % предоплаты"}. Не внесут
                    предоплату — бронь снимется сама, цветы вернутся на склад.
                  </p>
                  <Submit name="start" value="hold" className="w-full">
                    Оформить бронь
                  </Submit>
                </section>
                <section className="card space-y-2">
                  <h2>
                    Предоплата {pct}% · <span className="tabular-nums">{tenge(q.prepayment)}</span>
                  </h2>
                  <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Как внесена предоплата">
                    {(
                      [
                        ["paid", "Внесено наличными"],
                        ["invoice", "Выставить счёт Kaspi"],
                      ] as const
                    ).map(([v, label]) => (
                      <button
                        key={v}
                        type="button"
                        role="radio"
                        aria-checked={pay === v}
                        onClick={() => setPay(v)}
                        className={`btn min-h-11 px-2 text-sm ${pay === v ? "border-accent bg-mint text-accent-dark" : ""}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className="text-sm text-muted">
                    {pay === "paid"
                      ? "Заказ сразу станет «Предоплачен»."
                      : `Заказ встанет в «Бронь» с пометкой «Ожидается оплата». Выставьте счёт на ${tenge(q.prepayment)} в приложении Kaspi на номер ${kaspiOther ? "для счёта" : "клиента"}, а когда деньги придут, нажмите в заказе «Оплачено».`}
                  </p>
                  <Submit
                    name="start"
                    value={pay}
                    className="btn-primary w-full"
                    confirm={pay === "paid" ? `Предоплата ${tenge(q.prepayment)} наличными получена?` : undefined}
                  >
                    Создать заказ
                  </Submit>
                </section>
              </>
            )}
          </div>
        )}

        <section className="card space-y-1">
          <h2>Подтверждение клиенту</h2>
          <p className="text-sm text-muted">Текст появится, когда заказ будет создан: что забронировано, что оплачено, что ждём.</p>
        </section>
      </div>
    </ActionForm>
  );
}

// A known phone fills the empty fields from the client base, and its type
function fill(list: Client[], phone: string, now?: { name: string; company: string; email: string }) {
  const k = list.find((x) => x.phone === normalizePhone(phone));
  if (!k) return {};
  return {
    ...(!now?.name && { name: k.name }),
    ...(!now?.company && { company: k.company ?? "" }),
    ...(!now?.email && { email: k.email ?? "" }),
    clientType: k.clientType,
  };
}
