import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, Submit } from "@/components/ActionForm";
import { requireUser } from "@/lib/auth";
import { almatyDay, dm, dmhm, prettyPhone, tenge } from "@/lib/format";
import { currentSeason } from "@/services/catalog";
import { CLIENT_TYPES, clientList, lapsedClients, SEGMENTS, SORTS, type ClientType, type Segment, type Sort } from "@/services/clients";
import { BROADCAST_OFF } from "@/services/broadcast";
import { mutedChats } from "@/services/messages";
import { muteAction, unmuteAllAction } from "../actions";

export const metadata: Metadata = { title: "Клиенты" };

const who = (r: { company: string | null; name: string; phone: string }) => r.company || r.name || prettyPhone(r.phone);
const plural = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? "заказ" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "заказа" : "заказов");

// The client base: filters live in the URL, so «Выгрузить» and «Рассылка» take the same list
export default async function ClientsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const seg = sp.seg === "lapsed" || Object.hasOwn(SEGMENTS, sp.seg ?? "") ? (sp.seg as Segment | "lapsed") : null;
  const type = Object.hasOwn(CLIENT_TYPES, sp.type ?? "") ? (sp.type as ClientType) : null; // URL input: own keys only
  const q = sp.q ?? "";
  const sort = Object.hasOwn(SORTS, sp.sort ?? "") && sp.sort !== "name" ? (sp.sort as Sort) : null;
  const qs = new URLSearchParams(Object.entries({ seg, type, q, sort }).filter((e): e is [string, string] => !!e[1])).toString();
  const muted = await mutedChats();
  const chips: [string, string][] = [["", "Все"], ["season", SEGMENTS.season], ["lapsed", "Брали в прошлом сезоне, в этом нет"], ["none", SEGMENTS.none]];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1>Клиенты</h1>
        {user.role === "owner" && (
          <Link href="/clients/new" className="btn btn-primary">
            + Клиент
          </Link>
        )}
      </div>
      {user.role === "owner" && (
        <div className={`grid gap-2 ${BROADCAST_OFF ? "grid-cols-2" : "grid-cols-3"}`}>
          {!BROADCAST_OFF && (
            <Link href={`/clients/broadcast${qs ? `?${qs}` : ""}`} className="btn px-2">
              Рассылка
            </Link>
          )}
          <Link href="/clients/import" className="btn px-2">
            Импорт
          </Link>
          <a href={`/clients/export${qs ? `?${qs}` : ""}`} className="btn px-2" download>
            Выгрузить
          </a>
        </div>
      )}
      {muted.length > 0 && (
        <div className="card space-y-2 text-sm">
          <ActionForm action={unmuteAllAction} className="flex items-center justify-between gap-3">
            <span>
              Бот молчит в чатах: {muted.length}. <span className="text-muted">Чаты, которые ждут менеджера, не включаются.</span>
            </span>
            <Submit className="btn shrink-0 px-3" confirm={`Включить бота во всех чатах, где он молчит (${muted.length})?`}>
              Включить бота везде
            </Submit>
          </ActionForm>
          {/* which chats, each switched on by itself (Алиям 16.12.2026) */}
          <details>
            <summary className="cursor-pointer text-accent">Показать, в каких чатах</summary>
            <ul className="mt-2 divide-y divide-line">
              {muted.map((c) => (
                <li key={c.conversationId} className="flex items-center gap-3 py-2">
                  <Link href={`/clients/${c.id}#chat`} className="min-w-0 flex-1">
                    <span className="font-semibold">{who(c)}</span>
                    <span className="block text-muted">молчит с {dmhm(c.mutedAt!)}</span>
                  </Link>
                  <ActionForm action={muteAction} className="shrink-0" toast>
                    <input type="hidden" name="conversationId" value={c.conversationId} />
                    <Submit name="muted" value="0" className="btn-primary min-h-9 px-3 text-xs">
                      Включить
                    </Submit>
                  </ActionForm>
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 no-scrollbar">
        {chips.map(([k, label]) => (
          <Link
            key={k}
            href={`/clients${k || type ? `?${new URLSearchParams(Object.entries({ seg: k, type: type ?? "" }).filter((e) => e[1]))}` : ""}`}
            className={`shrink-0 rounded-full border px-3 py-1.5 text-sm ${(seg ?? "") === k ? "border-accent bg-accent text-white" : "border-line bg-white"}`}
          >
            {label}
          </Link>
        ))}
      </div>
      {seg === "lapsed" ? <Lapsed /> : <All q={q} type={type} seg={seg} sort={sort} />}
    </div>
  );
}

async function All({ q, type, seg, sort }: { q: string; type: ClientType | null; seg: Segment | null; sort: Sort | null }) {
  const season = await currentSeason();
  const rows = await clientList({ q, type, seg, sort, seasonId: season?.id });
  // the order as chips, keeping the filters; «Выгрузить» takes the same order (Nikita 15.12.2026)
  const sortHref = (k: string) => `/clients?${new URLSearchParams(Object.entries({ seg: seg ?? "", type: type ?? "", q, sort: k === "name" ? "" : k }).filter((e) => e[1]))}`;
  return (
    <>
      <form className="grid grid-cols-[1fr_auto] gap-2">
        {seg && <input type="hidden" name="seg" value={seg} />}
        {sort && <input type="hidden" name="sort" value={sort} />}
        <input name="q" defaultValue={q} type="search" placeholder="Телефон, имя, магазин" aria-label="Поиск" className="input" />
        <button className="btn">Найти</button>
        <select name="type" defaultValue={type ?? ""} aria-label="Тип клиента" className="input col-span-2">
          <option value="">Все типы</option>
          {Object.entries(CLIENT_TYPES).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      </form>
      <nav className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 pb-1 no-scrollbar" aria-label="Сортировка">
        <span className="shrink-0 text-sm text-muted">Сортировка:</span>
        {Object.entries(SORTS).map(([k, label]) => (
          <Link
            key={k}
            href={sortHref(k)}
            className={`shrink-0 rounded-full border px-3 py-1 text-sm ${(sort ?? "name") === k ? "border-accent bg-mint text-accent-dark" : "border-line bg-white"}`}
          >
            {label}
          </Link>
        ))}
      </nav>
      <p className="text-sm text-muted">
        {rows.length === 200 ? "Первые 200 — уточните поиск" : `Найдено: ${rows.length}`}
      </p>
      <ul className="card divide-y divide-line p-0">
        {rows.map((r) => (
          <li key={r.id}>
            <Link href={`/clients/${r.id}`} className="block px-4 py-3">
              <span className="flex items-baseline justify-between gap-2">
                <span className="font-semibold">{who(r)}</span>
                {r.orders > 0 && <span className="shrink-0 text-sm tabular-nums">{tenge(r.spent)}</span>}
              </span>
              <span className="block text-sm text-muted">
                {[
                  r.company && r.name,
                  (r.company || r.name) && prettyPhone(r.phone),
                  r.clientType !== "flower_shop" && CLIENT_TYPES[r.clientType],
                  r.orders > 0 ? `${r.orders} ${plural(r.orders)}, последний ${dm(almatyDay(new Date(r.lastOrderAt!)))}` : "без заказов",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </Link>
          </li>
        ))}
        {!rows.length && <li className="px-4 py-6 text-center text-muted">Никого не нашли</li>}
      </ul>
    </>
  );
}

// January calls (spec §5.6): each season_open goes from the client card after Tatiana reads it; «Рассылка» sends them all
async function Lapsed() {
  const season = await currentSeason();
  if (!season) return <p className="card">Сезона нет.</p>;
  const { prev, rows } = await lapsedClients(season);
  if (!prev) return <p className="card text-muted">Прошлого сезона в CRM нет — сравнивать не с чем.</p>;
  return (
    <>
      <p className="text-sm text-muted">
        Брали в «{prev.name}», в «{season.name}» не заказывали: {rows.length}
      </p>
      <ul className="card divide-y divide-line p-0">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center gap-3 px-4 py-3">
            <Link href={`/clients/${r.id}`} className="min-w-0 flex-1">
              <span className="font-semibold">{who(r)}</span>
              <span className="block text-sm text-muted">{r.took}</span>
              {r.writtenAt && <span className="block text-sm text-accent">написали {dm(almatyDay(new Date(r.writtenAt)))}</span>}
            </Link>
            <Link href={`/clients/${r.id}?msg=season_open#msg`} className="btn btn-primary min-h-9 shrink-0 text-xs">
              Написать
            </Link>
          </li>
        ))}
        {!rows.length && <li className="px-4 py-6 text-center text-muted">Все прошлогодние клиенты уже заказали</li>}
      </ul>
    </>
  );
}
