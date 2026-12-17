import { db } from "@/db";
import { seasons } from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { colOf, COL_LABEL, type Col } from "@/lib/board";
import { almatyDay, prettyPhone } from "@/lib/format";
import { toXlsx } from "@/lib/xlsx";
import { currentSeason } from "@/services/catalog";
import { leads } from "@/services/messages";
import { orderList } from "@/services/orders";

// «Excel» in a board column's header (Алиям 17.12.2026): the clients at that step of the funnel with names and phones, one row a
// client; the board's season, search and «Только букеты». ?col=lead is «Новый»: wrote, no order yet
export async function GET(req: Request) {
  await requireOwner();
  const sp = new URL(req.url).searchParams;
  const col = sp.get("col") ?? "";
  const q = sp.get("q") ?? "";
  const cur = await currentSeason();
  const season = (await db.select().from(seasons)).find((s) => s.id === sp.get("season")) ?? cur;
  if (!season || (col !== "lead" && !Object.hasOwn(COL_LABEL, col))) return new Response("Нет такой колонки", { status: 404 });

  const byPhone = new Map<string, { name: string; company: string | null; numbers: string[]; total: number }>();
  if (col === "lead") {
    if (season.id === cur?.id && sp.get("kind") !== "bouquets")
      for (const l of await leads(season.id, q)) byPhone.set(l.phone, { name: l.name, company: l.company, numbers: [], total: 0 });
  } else {
    const rows = (await orderList({ seasonId: season.id, statuses: [], q })).filter(
      (r) => colOf(r) === col && (sp.get("kind") !== "bouquets" || r.bouquets !== null),
    );
    for (const r of rows) {
      const c = byPhone.get(r.phone) ?? { name: r.name, company: r.company, numbers: [], total: 0 };
      c.numbers.push(r.number);
      c.total += r.total;
      byPhone.set(r.phone, c);
    }
  }

  const label = col === "lead" ? "Новый" : COL_LABEL[col as Col];
  const file = toXlsx(
    label,
    [
      { head: "Телефон", width: 18 },
      { head: "Имя", width: 22 },
      { head: "Магазин / компания", width: 28 },
      { head: "Заказы", width: 22, kind: "wrap" },
      { head: "Сумма", width: 14, kind: "money" },
    ],
    [...byPhone].map(([phone, c]) => [prettyPhone(phone), c.name, c.company, c.numbers.join(", "), c.numbers.length ? c.total : null]),
  );
  const day = almatyDay(new Date());
  return new Response(new Uint8Array(file), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="guldala-${col}-${day}.xlsx"; filename*=UTF-8''${encodeURIComponent(`Guldala ${label} ${day}.xlsx`)}`,
    },
  });
}
