import { requireUser } from "@/lib/auth";
import { currentSeason } from "@/services/catalog";
import { waitingManager } from "@/services/messages";
import { orderList } from "@/services/orders";

// The red count over «Сегодня» in the bottom bar (Алиям 17.12.2026): new requests waiting in «Заказ оформлен» plus the chats
// the bot handed to the manager and nobody answered yet. Confirming the order or answering the chat takes one off
export async function GET() {
  await requireUser();
  const season = await currentSeason();
  const [waiting, fresh] = await Promise.all([waitingManager(), season ? orderList({ seasonId: season.id, statuses: ["new"], q: "" }) : []]);
  return Response.json({ n: waiting.length + fresh.length }, { headers: { "cache-control": "no-store" } });
}
