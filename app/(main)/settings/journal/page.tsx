import type { Metadata } from "next";
import Link from "next/link";
import { BackLink } from "@/components/ui";
import { requireOwner } from "@/lib/auth";
import { dmhm } from "@/lib/format";
import { JOURNAL_FILTERS, journalLog, PAGE, SOURCES, type JournalFilter } from "@/services/journal";

export const metadata: Metadata = { title: "Журнал" };

const FILTER: Record<JournalFilter, string> = { errors: "Ошибки", crm: "Действия в CRM", login: "Входы", site: "Сайт" };

// «ключ: значение · ключ: значение», nested values as JSON
const describe = (d: Record<string, unknown>) =>
  Object.entries(d)
    .filter(([, v]) => v !== "" && v != null)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(" · ");

// «Настройки → Журнал» (Nikita 13.12.2026): who did what in the CRM, what came from the site, and every error, newest first.
// Orders, chats and bot runs keep their own journals: the order card, the client card, «Настройки → Ассистент».
export default async function JournalPage({ searchParams }: { searchParams: Promise<{ only?: string; page?: string }> }) {
  await requireOwner();
  const sp = await searchParams;
  const only = JOURNAL_FILTERS.find((f) => f === sp.only);
  const page = Math.max(0, Number(sp.page) || 0);
  const rows = await journalLog({ only, page });
  const href = (p: number) => `/settings/journal?${new URLSearchParams({ ...(only && { only }), ...(p && { page: String(p) }) })}`;

  return (
    <div className="space-y-4">
      <BackLink href="/more">Настройки</BackLink>
      <h1>Журнал</h1>
      <p className="text-xs text-muted">
        Каждое действие в CRM, вход, заявка и заказ с сайта, ошибка сервера: кто, когда, с какими данными и чем закончилось. Ключи и пароли не записываются. Заказы,
        переписка и бот ведут свои журналы: в карточке заказа, в карточке клиента и в «Ассистенте».
      </p>
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 no-scrollbar">
        {([["", "Все"], ...Object.entries(FILTER)] as [string, string][]).map(([k, label]) => (
          <Link
            key={k}
            href={`/settings/journal${k ? `?only=${k}` : ""}`}
            className={`shrink-0 rounded-full border px-3 py-1.5 text-sm ${(only ?? "") === k ? "border-accent bg-accent text-white" : "border-line bg-white"}`}
          >
            {label}
          </Link>
        ))}
      </div>
      <ul className="card divide-y divide-line p-0">
        {rows.map(({ entry: e, who }) => (
          <li key={e.id} className="space-y-1 px-4 py-3 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-muted">{dmhm(e.createdAt)}</span>
              <span className="font-medium">{e.action}</span>
              <span className="text-muted">· {who ?? SOURCES[e.source as keyof typeof SOURCES] ?? e.source}</span>
            </div>
            {e.result && <p className={e.ok ? "" : "text-up"}>{e.ok ? e.result : `Ошибка: ${e.result}`}</p>}
            {!e.result && !e.ok && <p className="text-up">Ошибка</p>}
            {Object.keys(e.details).length > 0 && <p className="text-xs break-words text-muted">{describe(e.details)}</p>}
          </li>
        ))}
        {!rows.length && <li className="px-4 py-3 text-muted">Записей нет</li>}
      </ul>
      <div className="flex justify-between">
        {page > 0 ? (
          <Link href={href(page - 1)} className="btn min-h-9 text-sm">
            ← Новее
          </Link>
        ) : (
          <span />
        )}
        {rows.length === PAGE && (
          <Link href={href(page + 1)} className="btn min-h-9 text-sm">
            Раньше →
          </Link>
        )}
      </div>
    </div>
  );
}
