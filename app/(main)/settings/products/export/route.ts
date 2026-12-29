import { requireOwner } from "@/lib/auth";
import { almatyDay } from "@/lib/format";
import { currentSeason, stockXlsx } from "@/services/catalog";
import { expireHolds } from "@/services/orders";

// «Выгрузить в Excel» on the Склад: the current season's stock
export async function GET() {
  await requireOwner();
  await expireHolds(); // a hold past its time no longer holds
  const season = await currentSeason();
  if (!season) return new Response("Сезона нет — остатки не считаются", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(new Uint8Array(await stockXlsx(season.id)), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="guldala-stock-${almatyDay(new Date())}.xlsx"`,
    },
  });
}
