"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createOrderAction } from "@/app/(main)/actions";
import { ActionForm, Submit } from "@/components/ActionForm";
import { LinesEditor } from "@/components/LinesEditor";
import { Field } from "@/components/ui";
import { agreedProblem, isValidPct, prepaymentAmount, shortages, type Rule } from "@/lib/calc";
import { dm, dmhm, normalizePhone, num, numbered, prettyPhone, tenge } from "@/lib/format";
import { computeQuote, type LineState, type ProductOpt } from "@/lib/quote";
import { balanceDue, hoursFor, negotiableFrom, pctOptions, prepayDiscountTerms, whiteOver, type SeasonSettings } from "@/lib/settings";

type Client = { phone: string; name: string; company: string | null; email: string | null; clientType: string };

// What is typed survives leaving the screen (Алиям 14.12.2026), as one of the drafts under «Черновики» (Алиям 17.12.2026):
// kept in this browser by id until the order is created or the draft is deleted
const DRAFTS = "guldala-quote-drafts";
const OLD = "guldala-quote-draft"; // the single draft of 14–17.12.2026, listed until it is opened or deleted
const CUR = "guldala-quote-current"; // this tab's draft id: «Заказ создан» deletes it
type Saved = Record<string, { at: number; d: Partial<Draft> }>;
function readDrafts(): Saved {
  let all: Saved = {};
  try {
    all = JSON.parse(localStorage.getItem(DRAFTS) || "{}") ?? {};
  } catch {} // broken drafts are no drafts
  try {
    const old = localStorage.getItem(OLD);
    if (old && !all.old) all.old = { at: 0, d: JSON.parse(old) };
  } catch {}
  return all;
}
function writeDrafts(all: Saved) {
  localStorage.setItem(DRAFTS, JSON.stringify(all));
  localStorage.removeItem(OLD);
}
const EXTRA = { time: "", method: "self_pickup", channel: "whatsapp", commentClient: "", commentInternal: "", agreedClassic: "", agreedDouble: "" };
// corporate bouquets (Nikita 15.12.2026): how many, the agreed price of one, one bouquet's varieties with their flowers
type Bouquets = { count: number; price: number; lines: { key: string; stems: number }[] };
type Draft = {
  kind: "packs" | "bouquets";
  bq: Bouquets;
  lines: LineState[];
  pct: number;
  date: string;
  pay: "paid" | "invoice";
  c: { phone: string; name: string; company: string; email: string; clientType: string };
  legal: boolean;
  kaspiOther: boolean;
  kaspi: string;
  x: typeof EXTRA;
};
type Props = {
  products: ProductOpt[];
  rules: Rule[];
  settings: SeasonSettings;
  today: string;
  pickupFrom: string;
  pickupTo: string;
  clients: Client[];
  types: Record<string, string>; // CLIENT_TYPES: «Цветочный магазин»…
  phone: string;
  draft: string; // ?draft=: the draft opened from «Черновики»
};

const noSubscribe = () => () => {};
// The drafts are only in this browser, so the form is drawn there (the server sends nothing for it)
export function Calculator(p: Props) {
  const browser = useSyncExternalStore(noSubscribe, () => true, () => false);
  return browser ? <Drafts {...p} /> : null;
}

// «Черновики · N» above the form; the form is a new draft, or the one opened from the list (?draft=)
function Drafts(p: Props) {
  const [all, setAll] = useState(readDrafts);
  const [id] = useState(() => (p.draft && all[p.draft] ? p.draft : Date.now().toString(36) + Math.random().toString(36).slice(2, 6)));
  const [initial] = useState(() => all[id] ?? null);
  const [open, setOpen] = useState(false);
  useEffect(() => sessionStorage.setItem(CUR, id), [id]);
  const save = useCallback(
    (d: Partial<Draft>) =>
      setAll((prev) => {
        const n = { ...prev, [id]: { at: Date.now(), d } };
        writeDrafts(n);
        return n;
      }),
    [id],
  );
  const remove = (x: string) => {
    const n = { ...all };
    delete n[x];
    writeDrafts(n);
    setAll(n);
    if (x === id) location.replace("/quote");
  };
  const list = Object.entries(all).sort(([, a], [, b]) => b.at - a.at);
  return (
    <>
      {list.length > 0 && (
        <section className="card space-y-2">
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-h-10 w-full items-center justify-between font-semibold">
            Черновики · {list.length}
            <span aria-hidden="true" className="text-muted">
              {open ? "▲" : "▼"}
            </span>
          </button>
          {open && (
            <>
              <ul className="divide-y divide-line">
                {list.map(([x, { at, d }]) => {
                  const who = [d.c?.company, d.c?.name].filter(Boolean).join(" · ") || (d.c?.phone ? prettyPhone(normalizePhone(d.c.phone) ?? d.c.phone) : "Без клиента");
                  const what = d.kind === "bouquets" ? `${d.bq?.count ?? 0} букет.` : `${(d.lines ?? []).reduce((a, l) => a + (l.packs || 0), 0)} пач.`;
                  return (
                    <li key={x} className="flex items-center gap-2 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold">{who}</p>
                        <p className="text-sm text-muted tabular-nums">{[what, at > 0 && dmhm(new Date(at))].filter(Boolean).join(" · ")}</p>
                      </div>
                      {x === id ? (
                        <span className="text-sm text-accent">открыт</span>
                      ) : (
                        // a full load: the form starts over from that draft
                        <a href={`/quote?draft=${x}`} className="btn min-h-9 text-xs">
                          Открыть
                        </a>
                      )}
                      <button type="button" onClick={() => confirm(`Удалить черновик: ${who}?`) && remove(x)} className="btn min-h-9 text-xs">
                        Удалить
                      </button>
                    </li>
                  );
                })}
              </ul>
              <p className="text-xs text-muted">Черновики хранятся в этом браузере: на другом телефоне или компьютере их не видно. Заказ создан — его черновик удаляется сам.</p>
            </>
          )}
        </section>
      )}
      <Form {...p} draft={initial?.d ?? null} at={initial?.at ?? 0} onSave={save} onDelete={() => remove(id)} />
    </>
  );
}

// «Вручную»: the price as Tatiana types, then one of the three ways to book it (review 09.11.2026, К28).
// Controlled only where the screen reacts while typing: phone → known client, lines / % / date → price and hours
function Form({ draft: d, at, onSave, onDelete, ...p }: Omit<Props, "draft"> & { draft: Partial<Draft> | null; at: number; onSave: (d: Draft) => void; onDelete: () => void }) {
  const s = p.settings;
  const [lines, setLines] = useState<LineState[]>(() => {
    const keys = new Set(["classic", "double", ...p.products.map((x) => x.id)]);
    const kept = (d?.lines ?? []).filter((l) => keys.has(l.key)); // a product taken off the Склад since is dropped
    return kept.length ? kept : [{ key: "classic", packs: Math.ceil(s.min_order_stems / s.pack_size) }];
  });
  const [pct, setPct] = useState(d?.pct !== undefined && isValidPct(d.pct, s, true) ? d.pct : s.prepayment_min_pct);
  const [own, setOwn] = useState(pctOptions(s).includes(pct) ? "" : String(pct)); // «Свой %»: what is typed, maybe half-typed
  const [date, setDate] = useState(d?.date ?? "");
  const [pay, setPay] = useState<"paid" | "invoice">(d?.pay === "invoice" ? "invoice" : "paid");
  const [c, setC] = useState(() => ({ phone: p.phone, name: "", company: "", email: "", clientType: "flower_shop", ...fill(p.clients, p.phone), ...d?.c }));
  const [find, setFind] = useState("");
  const [legal, setLegal] = useState(!!d?.legal); // «физ. лицо» by default, as on the site (call 14.12.2026)
  const [kaspiOther, setKaspiOther] = useState(!!d?.kaspiOther);
  const [kaspi, setKaspi] = useState(d?.kaspi ?? "");
  const [x, setX] = useState({ ...EXTRA, ...d?.x }); // the fields under «Вывоз, откуда заказ, комментарии» and the time
  const [kind, setKind] = useState<Draft["kind"]>(d?.kind === "bouquets" ? "bouquets" : "packs");
  const [bq, setBq] = useState<Bouquets>(() => {
    const kept = (d?.bq?.lines ?? []).filter((l) => p.products.some((x) => x.id === l.key));
    return { count: d?.bq?.count ?? 0, price: d?.bq?.price ?? 0, lines: kept.length ? kept : [{ key: p.products[0]?.id ?? "", stems: 0 }] };
  });
  const now = JSON.stringify({ kind, bq, lines, pct, date, pay, c, legal, kaspiOther, kaspi, x } satisfies Draft);
  const [blank] = useState(now); // the form as it opened: untouched, it writes nothing (another client's draft stays)
  useEffect(() => {
    if (now !== blank) onSave(JSON.parse(now));
  }, [now, blank, onSave]);
  const known = p.clients.some((x) => x.phone === normalizePhone(c.phone));
  const onPhone = (phone: string) => setC((x) => ({ ...x, phone, ...fill(p.clients, phone, x) }));
  // the manager's own price of a tulip (Nikita 30.12.2026); an empty field = by the grid
  const agreed = { classic: x.agreedClassic ? Number(x.agreedClassic) : null, double: x.agreedDouble ? Number(x.agreedDouble) : null };
  const q = computeQuote({ ...p, lines, pct, manager: true, date: date || null, agreed });
  const isAgreed = q.rows.some((r) => agreed[r.tulipType] !== null);
  const bouquets = kind === "bouquets";
  const byId = new Map(p.products.map((x) => [x.id, x]));
  const total = bouquets ? bq.count * bq.price : q.total;
  const prepayment = bouquets ? prepaymentAmount(total, pct) : q.prepayment;
  const bqProblems = [
    ...(bq.count >= 1 ? [] : ["Сколько букетов: от 1"]),
    ...(bq.price >= 1 ? [] : ["Цена за букет: впишите договорную"]),
    ...(bq.lines.length && bq.lines.every((l) => byId.has(l.key) && l.stems >= 1) ? [] : ["В каждой строке букета: сорт и сколько его тюльпанов"]),
    ...(new Set(bq.lines.map((l) => l.key)).size < bq.lines.length ? ["Сорт в букете дважды: сложите в одну строку"] : []),
    ...shortages(
      bq.lines.filter((l) => byId.has(l.key)).map((l) => ({ productId: l.key, name: numbered(byId.get(l.key)!.name, byId.get(l.key)!.number), qtyStems: l.stems * bq.count, packSize: 1 })),
      new Map(p.products.map((x) => [x.id, x.freeStems])),
    ),
  ];
  const colored = bouquets || q.allColored;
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
  const badPrice = isAgreed && agreedProblem(agreed);
  const warnings = [
    ...(bouquets ? bqProblems : [...q.problems, ...(badPrice ? [badPrice] : []), ...(q.priced.missing ? ["Нет цены на сегодня — проверьте сетку"] : []), ...q.shortages]),
    ...(phoneBad ? ["Телефон клиента: +7 и 10 цифр, например +7 777 123 45 67"] : []),
    ...(kaspiBad ? ["Номер для счёта Kaspi: +7 и 10 цифр"] : []),
    ...(legal && !c.company.trim() ? ["Юр. лицо: укажите название компании"] : []),
  ];
  const ready = colored && !warnings.length;
  // the site and the bot are refused past it; the manager decides herself, so only a note
  const white = !bouquets && q.allColored && whiteOver(q.rows.map((r) => ({ color: p.products.find((x) => x.id === r.productId)?.color ?? null, ...r })), s);

  return (
    // grid gap, not space-y: the blocks sit inside the display:contents wrapper below, which space-y doesn't reach
    <ActionForm action={createOrderAction} className="grid gap-4">
      {/* Enter in a field would press the first button and book a hold nobody chose */}
      <div className="contents" onKeyDown={(e) => e.key === "Enter" && e.target instanceof HTMLInputElement && e.preventDefault()}>
        <input type="hidden" name="lines" value={q.rows.map((r) => `${r.productId}:${r.qtyPacks}`).join(",")} />
        <input type="hidden" name="pct" value={pct} />
        <input type="hidden" name="kind" value={kind} />
        {bouquets && (
          <>
            <input type="hidden" name="bouquets" value={bq.count} />
            <input type="hidden" name="bouquetPrice" value={bq.price} />
            <input type="hidden" name="bouquetLines" value={bq.lines.map((l) => `${l.key}:${l.stems}`).join(",")} />
          </>
        )}

        {d && (
          <p className="flex items-center justify-between gap-3 rounded-xl bg-mint px-3 py-2 text-sm text-accent-dark">
            {at > 0 ? `Черновик от ${dmhm(new Date(at))}` : "Черновик"}
            <button type="button" onClick={() => confirm("Удалить этот черновик?") && onDelete()} className="btn min-h-9 shrink-0 text-xs">
              Удалить черновик
            </button>
          </p>
        )}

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

        {/* «где оформить корпоративные букеты» (Алиям, 15.12.2026): the same order, the bouquets off the same stock */}
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Что заказывают">
          {(
            [
              ["packs", "Тюльпаны пачками"],
              ["bouquets", "Корпоративные букеты"],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={kind === v}
              onClick={() => setKind(v)}
              className={`btn min-h-11 px-2 text-sm ${kind === v ? "border-accent bg-mint text-accent-dark" : ""}`}
            >
              {label}
            </button>
          ))}
        </div>

        {bouquets ? (
          <BouquetEditor bq={bq} onChange={setBq} products={p.products} />
        ) : (
          <>
            <LinesEditor lines={lines} onChange={setLines} products={p.products} allowAny prices={q.prices} />
            <section className="card space-y-2">
              <h2>Договорная цена за тюльпан</h2>
              <div className="grid grid-cols-2 gap-3">
                {(
                  [
                    ["classic", "agreedClassic", "Классические, ₸ за шт"],
                    ["double", "agreedDouble", "Пионовидные, ₸ за шт"],
                  ] as const
                )
                  .filter(([type]) => q.rows.some((r) => r.tulipType === type))
                  .map(([, name, label]) => (
                    <Field key={name} label={label}>
                      <input
                        name={name}
                        inputMode="numeric"
                        value={x[name]}
                        onChange={(e) => setX({ ...x, [name]: e.target.value.replace(/\D/g, "").slice(0, 6) })}
                        placeholder="по сетке"
                        className="input text-lg font-semibold"
                      />
                    </Field>
                  ))}
              </div>
              <p className="text-sm text-muted">Пусто — цена CRM. Заказ делят на несколько накладных — оформите несколько заказов и поставьте в каждом одну цену.</p>
            </section>
          </>
        )}

        <section className="card space-y-3">
          <div>
            <span className="label">Предоплата</span>
            {/* «Без предоплаты» on a row of its own: the percents keep their width on a phone */}
            <div className="grid grid-cols-7 gap-1" role="group" aria-label="Предоплата">
              {pctOptions(s).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => {
                    setPct(v);
                    setOwn("");
                  }}
                  aria-pressed={v === pct}
                  className={`btn min-h-10 min-w-0 px-0 text-xs ${v === 0 ? "col-span-7" : ""} ${v === pct ? "btn-primary" : ""}`}
                >
                  {v ? `${v}%` : "Без предоплаты"}
                </button>
              ))}
            </div>
            {/* any whole % for this order, e.g. 25 (Алиям 17.12.2026) */}
            <label className="mt-2 flex items-center gap-2 text-sm">
              <span className="text-muted">Свой процент</span>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                step={1}
                value={own}
                placeholder="%"
                onChange={(e) => {
                  const v = e.target.value;
                  setOwn(v);
                  if (v !== "" && isValidPct(Number(v), s, true)) setPct(Number(v));
                }}
                aria-invalid={own !== "" && !isValidPct(Number(own), s, true)}
                className="input min-h-10 w-20 aria-invalid:border-up"
              />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Дата выдачи">
              <input name="pickupDate" type="date" value={date} min={p.pickupFrom} max={p.pickupTo} onChange={(e) => setDate(e.target.value)} className="input" />
            </Field>
            <Field label={`Время (${hoursFor(s, date || null)})`}>
              <input name="pickupTime" type="time" value={x.time} onChange={(e) => setX({ ...x, time: e.target.value })} className="input" />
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
                    <input type="radio" name="pickupMethod" value={v} checked={x.method === v} onChange={() => setX({ ...x, method: v })} className="size-5" />
                    {label}
                  </label>
                ))}
              </div>
              <Field label="Откуда заказ">
                <select name="channel" value={x.channel} onChange={(e) => setX({ ...x, channel: e.target.value })} className="input">
                  <option value="whatsapp">WhatsApp</option>
                  <option value="instagram">Instagram</option>
                  <option value="telegram">Telegram</option>
                  <option value="phone">Звонок</option>
                  <option value="in_person">Лично</option>
                </select>
              </Field>
              <Field label="Комментарий клиента">
                <textarea name="commentClient" rows={2} value={x.commentClient} onChange={(e) => setX({ ...x, commentClient: e.target.value })} className="input" />
              </Field>
              <Field label="Внутренний комментарий (клиент не видит)">
                <textarea name="commentInternal" rows={2} value={x.commentInternal} onChange={(e) => setX({ ...x, commentInternal: e.target.value })} className="input" />
              </Field>
            </div>
          </details>
        </section>

        {/* the prepayment and the rest are what the client asks about: big, apart from each other (review 09.11.2026, К26) */}
        <div className="card space-y-2">
          {bouquets && (
            <div className="flex items-baseline justify-between gap-3 px-3 text-muted">
              <span>
                Букеты: {num(bq.count)} × {tenge(bq.price)}
              </span>
              <span className="tabular-nums">{num(bq.count * bq.lines.reduce((a, l) => a + l.stems, 0))} тюльпанов</span>
            </div>
          )}
          {!bouquets && q.discount.amount > 0 && (
            <div className="flex items-baseline justify-between gap-3 px-3 text-accent-dark">
              <span className="font-semibold">Скидка {q.discount.pct}% за 100% предоплату</span>
              <span className="font-bold tabular-nums">−{tenge(q.discount.amount)}</span>
            </div>
          )}
          <div className="flex items-baseline justify-between gap-3 px-3">
            <span className="text-xl font-extrabold">Итого</span>
            <span className="text-3xl font-extrabold tabular-nums">{tenge(total)}</span>
          </div>
          {pct > 0 && (
            <div className="flex items-baseline justify-between gap-3 rounded-xl bg-mint px-3 py-2 text-accent-dark">
              <span className="text-lg font-semibold">Предоплата {pct}%</span>
              <span className="text-2xl font-extrabold tabular-nums">{tenge(prepayment)}</span>
            </div>
          )}
          <div className="flex items-baseline justify-between gap-3 px-3">
            {/* «вторая часть оплаты вносится до 15 февраля, не позже» (call 14.12.2026): the day from the season's settings */}
            <span className="text-lg font-semibold">
              {pct ? "Остаток оплаты" : "Оплата"} {due ? `до ${dm(due)}` : "при выдаче"}
            </span>
            <span className="text-xl font-bold tabular-nums">{tenge(total - prepayment)}</span>
          </div>
          {!bouquets && !isAgreed && q.priced.validUntil && <p className="px-3 font-semibold">Цена действует до {dm(q.priced.validUntil)}</p>}
          {!bouquets && !isAgreed && q.negotiable && (
            <p className="px-3 text-sm text-warn">
              От {num(negotiableFrom(s))} шт цена договорная: здесь цена по сетке, свою впишите выше, в «Договорная цена за тюльпан».
            </p>
          )}
          {!bouquets && pct === 100 && !q.discount.pct && prepayDiscountTerms(s).pct > 0 && (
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

        {!colored ? (
          <p className="text-center text-sm text-muted">Чтобы оформить заказ, выберите цвет в каждой строке</p>
        ) : (
          <div className={`space-y-3 ${ready ? "" : "pointer-events-none opacity-50"}`}>
            {pct === 0 ? (
              <section className="card space-y-2">
                <h2>Без предоплаты</h2>
                <p className="text-sm text-muted">
                  Цветы отложены, бронь не снимется сама: заказ сразу встанет в «Предоплачен». Оплата {tenge(total)} — {due ? `до ${dm(due)}` : "при выдаче"}.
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
                    Цветы отложены на {s.hold_days} дн.{s.price_lock_on === "confirmed" && !bouquets && !isAgreed && ", цена по сетке сегодняшнего дня держится всю бронь при любом % предоплаты"}. Не внесут
                    предоплату — бронь снимется сама, цветы вернутся на склад.
                  </p>
                  <Submit name="start" value="hold" className="w-full">
                    Оформить бронь
                  </Submit>
                </section>
                <section className="card space-y-2">
                  <h2>
                    Предоплата {pct}% · <span className="tabular-nums">{tenge(prepayment)}</span>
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
                      : `Заказ встанет в «Бронь» с пометкой «Ожидается оплата». Выставьте счёт на ${tenge(prepayment)} в приложении Kaspi на номер ${kaspiOther ? "для счёта" : "клиента"}, а когда деньги придут, нажмите в заказе «Оплачено».`}
                  </p>
                  <Submit
                    name="start"
                    value={pay}
                    className="btn-primary w-full"
                    confirm={pay === "paid" ? `Предоплата ${tenge(prepayment)} наличными получена?` : undefined}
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

// One bouquet's varieties, how many bouquets and the agreed price of one: the price is always agreed (Nikita 15.12.2026),
// wrapping is counted apart, outside the CRM
function BouquetEditor({ bq, onChange, products }: { bq: Bouquets; onChange: (b: Bouquets) => void; products: ProductOpt[] }) {
  const digits = (v: string) => Number(v.replace(/\D/g, "").slice(0, 9));
  const set = (i: number, patch: Partial<Bouquets["lines"][number]>) => onChange({ ...bq, lines: bq.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const groups = new Map<string, ProductOpt[]>(); // not Map.groupBy: older phones' Safari lacks it
  for (const x of products) groups.set(x.group, [...(groups.get(x.group) ?? []), x]);
  const per = bq.lines.reduce((a, l) => a + l.stems, 0);
  return (
    <section className="card space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Букетов, шт">
          <input value={bq.count || ""} onChange={(e) => onChange({ ...bq, count: digits(e.target.value) })} inputMode="numeric" placeholder="50" className="input text-lg font-semibold" />
        </Field>
        <Field label="Цена за букет, ₸">
          <input value={bq.price || ""} onChange={(e) => onChange({ ...bq, price: digits(e.target.value) })} inputMode="numeric" placeholder="договорная" className="input text-lg font-semibold" />
        </Field>
      </div>
      <div>
        <span className="label">Один букет: сорта и сколько тюльпанов каждого</span>
        <div className="space-y-2">
          {bq.lines.map((l, i) => (
            <div key={i} className="grid grid-cols-[minmax(0,1fr)_4.5rem_2.75rem] gap-2">
              <select value={l.key} onChange={(e) => set(i, { key: e.target.value })} aria-label="Сорт" className="input">
                {[...groups].map(([label, ps]) => (
                  <optgroup key={label} label={label}>
                    {ps.map((x) => (
                      <option key={x.id} value={x.id}>
                        {numbered(x.name, x.number)} · свободно {num(Math.max(0, x.freeStems))} шт
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <input value={l.stems || ""} onChange={(e) => set(i, { stems: digits(e.target.value) })} inputMode="numeric" placeholder="шт" aria-label="Тюльпанов в букете" className="input text-center" />
              <button type="button" onClick={() => onChange({ ...bq, lines: bq.lines.filter((_, j) => j !== i) })} aria-label="Убрать сорт" className="btn px-0 text-muted">
                ✕
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={() => onChange({ ...bq, lines: [...bq.lines, { key: products.find((x) => !bq.lines.some((l) => l.key === x.id))?.id ?? "", stems: 0 }] })}
          className="btn mt-2 w-full border-dashed text-muted"
        >
          + сорт
        </button>
      </div>
      <p className="text-sm text-muted">
        В букете {num(per)} тюльпанов, всего {num(per * bq.count)} шт: их возьмём со склада по сортам. Упаковку считайте отдельно.
      </p>
    </section>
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

// On the «Заказ создан» screen: the order is made, this tab's draft goes
export function DraftDone() {
  useEffect(() => {
    const id = sessionStorage.getItem(CUR);
    if (!id) return;
    const all = readDrafts();
    delete all[id];
    writeDrafts(all);
    sessionStorage.removeItem(CUR);
  }, []);
  return null;
}
