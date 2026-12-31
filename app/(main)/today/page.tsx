import type { Metadata } from "next";
import Link from "next/link";
import { CHANNEL_STATE } from "@/integrations/messaging";
import type { Status } from "@/lib/calc";
import { almatyDay, dmhm, hm, num, numbered, prettyPhone, tenge } from "@/lib/format";
import { currentSeason, stockTable } from "@/services/catalog";
import { channelInfo, draftClients, waitingManager, wroteNoOrder } from "@/services/messages";
import { orderList } from "@/services/orders";
import { lineLabel } from "@/services/settings";

export const metadata: Metadata = { title: "Сегодня" };

// Spec §5.1 after the board: order counters live on the board, here only what the board doesn't show
export default async function TodayPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const onlyMuted = (await searchParams).wrote === "muted";
  const season = await currentSeason();
  if (!season)
    return (
      <p className="card">
        Сезона нет — <Link href="/settings" className="text-accent underline">создайте его в настройках</Link>.
      </p>
    );
  const statuses: Status[] = ["prepaid", "ready", ...(season.settings.issue_on_full_payment_allowed ? (["confirmed"] as const) : [])];
  const [pickups, fresh, stock, channel, wrote, drafts, waiting] = await Promise.all([
    orderList({ seasonId: season.id, statuses, q: "", pickupDate: almatyDay(new Date()) }),
    orderList({ seasonId: season.id, statuses: ["new"], q: "" }),
    stockTable(season.id),
    channelInfo(),
    wroteNoOrder(season.id),
    draftClients(),
    waitingManager(),
  ]);
  const label = (c: { company: string | null; name: string; phone: string }) => c.company || c.name || prettyPhone(c.phone);
  // only the chats the bot is quiet in: with a hundred a day the manager won't scroll to them (Алиям 16.12.2026)
  const quiet = wrote.filter((w) => w.mutedAt);
  const shown = onlyMuted ? quiet : wrote;
  // a color × type opens into its varieties, each with its own count, as on the Склад (Nikita 12.12.2026)
  const byLine = Map.groupBy(
    stock.filter((r) => r.product.isActive),
    (r) => lineLabel(r.product.color, r.product.tulipType),
  );
  const low = (r: (typeof stock)[number]) => r.planned !== null && r.available < r.planned * 0.1;

  return (
    <div className="space-y-4">
      <h1>Сегодня</h1>

      <Link href="/settings/whatsapp" className={`card flex items-baseline justify-between gap-2 ${channel.state && channel.state !== "active" ? "border-up bg-up-bg" : ""}`}>
        <span className="font-semibold">WhatsApp</span>
        <span className={`text-right text-sm ${channel.state === "active" ? "text-accent-dark" : "text-up"}`}>
          {channel.state ? `${CHANNEL_STATE[channel.state] ?? channel.state} · ${dmhm(channel.stateAt!)}` : "статус неизвестен — проверьте в настройках"}
        </span>
      </Link>

      {/* the red count over «Сегодня» = these requests + the chats below (Алиям 17.12.2026); confirmed → it leaves */}
      {fresh.length > 0 && (
        <section className="card space-y-2 border-warn bg-warn-bg">
          <h2>Новые заявки: {fresh.length}</h2>
          <p className="text-sm text-muted">С сайта и от бота, ждут проверки: подтвердите — заказ уйдёт в «Бронь».</p>
          <ul className="divide-y divide-line text-sm">
            {fresh.map((r) => (
              <li key={r.id}>
                <Link href={`/orders/${r.id}`} className="block py-2">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-accent underline">{label(r)}</span>
                    <span className="text-muted tabular-nums">{r.number}</span>
                  </span>
                  <span className="block text-muted">
                    {r.bouquets ? `${r.bouquets} букет.` : `${r.packs} пач.`} · {tenge(r.total)} · {dmhm(r.createdAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* the bot handed these chats over and keeps quiet there: until someone answers the client, nobody does (14.12.2026) */}
      {waiting.length > 0 && (
        <section className="card space-y-2 border-up bg-up-bg">
          <h2>Ждут менеджера: {waiting.length}</h2>
          <ul className="divide-y divide-line text-sm">
            {waiting.map((w) => (
              <li key={`${w.id} ${w.at}`}>
                <Link href={`/clients/${w.id}#chat`} className="block py-2">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-accent underline">{label(w)}</span>
                    <span className="text-muted">{dmhm(w.at!)}</span>
                  </span>
                  {w.reason && <span className="block text-muted">{w.reason}</span>}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {drafts.length > 0 && (
        <section className="card space-y-2">
          <h2>Черновики бота: {drafts.reduce((a, d) => a + d.drafts, 0)}</h2>
          <ul className="divide-y divide-line text-sm">
            {drafts.map((d) => (
              <li key={d.id}>
                <Link href={`/clients/${d.id}#chat`} className="block py-2 text-accent underline">
                  {label(d)}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Link href="/issue" className="card flex items-baseline justify-between gap-2">
        <span className="font-semibold">Выдачи сегодня</span>
        <span className="text-2xl font-extrabold tabular-nums">
          {pickups.length} <span className="text-sm font-semibold text-muted">· {pickups.reduce((a, r) => a + r.packs, 0)} пач.</span>
        </span>
      </Link>

      <section className="card space-y-2">
        <h2>Остатки по сортам</h2>
        <p className="text-sm text-muted">Свободно, в штуках. Нажмите на группу — откроются сорта.</p>
        <div className="divide-y divide-line text-sm">
          {[...byLine].map(([line, rows]) => (
            <details key={line}>
              <summary className="flex cursor-pointer items-baseline justify-between gap-2 py-2">
                <span className="font-medium">{line}</span>
                <span className={`font-semibold tabular-nums ${rows.some(low) ? "text-up" : ""}`}>{num(rows.reduce((a, r) => a + Math.max(0, r.available), 0))} шт</span>
              </summary>
              <table className="mb-2 w-full">
                <tbody className="divide-y divide-line">
                  {rows.map((r) => (
                    <tr key={r.product.id}>
                      <td className="py-1.5 pl-4">
                        {numbered(r.product.name, r.product.number)}
                        {r.product.varieties && r.product.varieties !== r.product.name && <span className="block text-xs text-muted">{r.product.varieties}</span>}
                      </td>
                      <td className={`py-1.5 text-right tabular-nums ${low(r) ? "text-up" : ""}`}>{num(Math.max(0, r.available))} шт</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          ))}
        </div>
      </section>

      <section id="wrote" className="card space-y-2">
        <h2>Написали, но заказа нет</h2>
        <p className="text-sm text-muted">За последние сутки, без активного заказа в этом сезоне.</p>
        <nav className="flex gap-2" aria-label="Фильтр">
          {(
            [
              ["", `Все: ${wrote.length}`],
              ["muted", `Бот молчит: ${quiet.length}`],
            ] as const
          ).map(([k, t]) => (
            <Link
              key={k}
              href={k ? "/today?wrote=muted#wrote" : "/today#wrote"}
              className={`rounded-full border px-3 py-1 text-sm ${(onlyMuted ? "muted" : "") === k ? "border-accent bg-mint text-accent-dark" : "border-line bg-white"}`}
            >
              {t}
            </Link>
          ))}
        </nav>
        <ul className="divide-y divide-line text-sm">
          {shown.map((w) => (
            <li key={`${w.id} ${w.at}`}>
              <Link href={`/clients/${w.id}#chat`} className="flex items-baseline justify-between gap-2 py-2">
                <span className="text-accent underline">{label(w)}</span>
                <span className="text-muted">
                  {w.mutedAt ? "бот молчит · " : ""}
                  {hm(w.at!)}
                </span>
              </Link>
            </li>
          ))}
          {!shown.length && <li className="py-2 text-muted">Никого</li>}
        </ul>
      </section>
    </div>
  );
}
