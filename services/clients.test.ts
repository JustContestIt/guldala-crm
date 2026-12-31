// Integration: real Postgres (TEST_DATABASE_URL), recreated by tests/db-setup.ts
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { fakeProvider } from "@/integrations/messaging";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const enabled = !!process.env.TEST_DATABASE_URL;

describe.skipIf(!enabled)("clients service", async () => {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { clientList, clientsXlsx, deleteClient, lapsedClients, updateClient } = await import("./clients");
  const { unzip } = await import("@/tests/xlsx");
  const { clientChat, sendMessage, whatsappConversation } = await import("./messages");

  it("lists last season's clients without a live order this season", async () => {
    await db.execute(
      sql`truncate users, clients, seasons, products, price_rules, stock_plans, stock_adjustments, orders, order_items, payments, order_events, conversations, messages cascade`,
    );
    const season = (name: string, year: number, status: "open" | "closed") => ({
      name,
      ordersOpenFrom: `${year - 1}-10-20`,
      peakDate: `${year}-03-08`,
      pickupFrom: `${year}-03-01`,
      pickupTo: `${year}-03-08`,
      status,
      settings: DEFAULT_SETTINGS,
    });
    const [prev, cur] = await db.insert(s.seasons).values([season("Тюльпаны 2026", 2026, "closed"), season("Тюльпаны 2027", 2027, "open")]).returning();
    const [red] = await db.insert(s.products).values({ name: "Красный классический", tulipType: "classic", color: "red" }).returning();
    const cs = await db
      .insert(s.clients)
      .values(["A", "B", "C", "D", "E"].map((name, i) => ({ phone: `+7701000000${i}`, name, source: "import" as const })))
      .returning();
    const [a, b, c, d, e] = cs.map((x) => x.id);
    let n = 0;
    const order = async (clientId: string, seasonId: string, status: (typeof s.orders.$inferInsert)["status"], packs = 4) => {
      const [o] = await db
        .insert(s.orders)
        .values({ number: `T-${++n}`, seasonId, clientId, status, createdBy: "operator", prepaymentPct: 40, subtotal: packs * 6000, total: packs * 6000 })
        .returning();
      await db.insert(s.orderItems).values({ orderId: o.id, productId: red.id, qtyPacks: packs, packSize: 30, qtyStems: packs * 30, unitPrice: 200, lineTotal: packs * 6000 });
    };
    await order(a, prev.id, "issued");
    await order(a, prev.id, "issued", 2);
    await order(b, prev.id, "issued");
    await order(b, cur.id, "confirmed"); // ordered again
    await order(c, prev.id, "issued");
    await order(c, cur.id, "cancelled"); // a cancelled order is no order
    await order(d, prev.id, "cancelled"); // took nothing last season
    await order(e, cur.id, "new");

    const r = await lapsedClients(cur);
    expect(r.prev?.id).toBe(prev.id);
    expect(r.rows.map((x) => [x.name, x.took, x.writtenAt])).toEqual([
      ["A", "Красный классический 6 пач.", null],
      ["C", "Красный классический 4 пач.", null],
    ]);

    // season_open sent to A shows as written
    ok(await sendMessage({ phone: "+77010000000", text: "Здравствуйте!", templateKey: "season_open" }, null, { ...fakeProvider, send: async () => ({ messageId: "w" }) }));
    const after = await lapsedClients(cur);
    expect(after.rows.map((x) => !!x.writtenAt)).toEqual([true, false]);

    // the list's order is the export's order (Nikita 15.12.2026): live orders only, cancelled ones don't count
    const names = async (sort: "name" | "spent" | "orders" | "last") => (await clientList({ q: "", sort })).map((x) => x.name).join("");
    expect(await names("name")).toBe("ABCDE");
    expect(await names("spent")).toBe("BACED"); // B 48 000, A 36 000, C and E 24 000 by name, D only a cancelled one
    expect(await names("orders")).toBe("BACED"); // B and A two each (B spent more), C and E one
    expect(await names("last")).toBe("ECBAD"); // by the newest live order, D has none
    const sheet = unzip(clientsXlsx(await clientList({ q: "", sort: "orders" }))).get("xl/worksheets/sheet1.xml")!;
    expect([...sheet.matchAll(/r="B\d+" t="inlineStr" s="2"><is><t xml:space="preserve">(\w)</g)].map((m) => m[1])).toEqual(["B", "A", "C", "E", "D"]);
    expect(sheet).toContain(">+7 701 000 00 01<"); // the phone as people write it
  });

  it("deletes a client without orders together with the chat; one with orders stays (16.12.2026)", async () => {
    const { clientId, conversationId } = await whatsappConversation("+18482279987");
    const [m] = await db.insert(s.messages).values({ conversationId, direction: "in", author: "client", text: "*662313* is your verification code", status: "delivered" }).returning();
    await db.insert(s.assistantRuns).values({ conversationId, messageId: m.id, mode: "auto", model: "x", effort: "low", rules: "h", outcome: "sent", ms: 1 });
    expect(await deleteClient(clientId)).toEqual({ ok: true, phone: "+18482279987" });
    expect(await db.select().from(s.conversations).where(sql`id = ${conversationId}`)).toEqual([]);
    expect(await db.select().from(s.messages).where(sql`id = ${m.id}`)).toEqual([]);
    const [withOrders] = await db.select().from(s.clients).where(sql`name = 'B'`);
    expect(await deleteClient(withOrders.id)).toMatchObject({ ok: false, error: expect.stringContaining("есть заказы") });
    expect(await deleteClient(clientId)).toMatchObject({ ok: false });
  });

  it("a new phone keeps the client's orders and chat; a number of another card joins the two after a yes (31.12.2026)", async () => {
    const byPhone = async (phone: string) => (await db.select().from(s.clients).where(sql`phone = ${phone}`))[0];
    const say = async (phone: string, text: string, at: string) => {
      const { clientId, conversationId } = await whatsappConversation(phone);
      await db.insert(s.messages).values({ conversationId, direction: "in", author: "client", text, status: "delivered", createdAt: new Date(at) });
      await db.update(s.conversations).set({ lastMessageAt: new Date(at) }).where(sql`id = ${conversationId}`);
      return clientId;
    };
    const texts = async (id: string) => (await clientChat(id))!.messages.map((m) => [m.chatId, m.text]);
    const card = { name: "B", company: "", email: "", clientType: "new" as const, notes: "звонить вечером" };
    const b = await byPhone("+77010000001"); // two orders
    await say(b.phone, "заказала на сайте", "2026-12-01T10:00:00Z");

    expect(await updateClient(b.id, { ...card, phone: "123" })).toMatchObject({ ok: false, error: expect.stringContaining("+7 и 10 цифр") });
    expect(await updateClient(b.id, { ...card, phone: "8 701 000 00 01" })).toMatchObject({ ok: true, was: null }); // the same number typed another way
    expect(await updateClient(b.id, { ...card, phone: "8 701 555 00 01" })).toMatchObject({ ok: true, merged: false, was: "+77010000001", phone: "+77015550001" });
    expect(await updateClient(b.id, card)).toMatchObject({ ok: true, was: null, phone: "+77015550001" }); // the field untouched

    // both numbers write: one card, one dialog
    expect(await say("+77015550001", "теперь пишу отсюда", "2026-12-02T10:00:00Z")).toBe(b.id);
    expect(await say("+77010000001", "а это старый номер", "2026-12-03T10:00:00Z")).toBe(b.id);
    expect(await texts(b.id)).toEqual([["77010000001", "заказала на сайте"], ["77015550001", "теперь пишу отсюда"], ["77010000001", "а это старый номер"]]);
    expect(await byPhone("+77010000001")).toBeUndefined();

    // the client's other number already has a card with an order and a chat
    const lead = await say("+77020000009", "Здравствуйте, это я", "2026-12-04T10:00:00Z");
    await db.update(s.clients).set({ name: "Бота", company: "Гүлдер", clientType: "reseller", notes: "спрашивала белые" }).where(sql`id = ${lead}`);
    const c = await byPhone("+77010000002");
    const old = new Date("2026-11-01T10:00:00Z");
    const [moved] = await db.update(s.orders).set({ clientId: lead, updatedAt: old }).where(sql`client_id = ${c.id} and status = 'cancelled'`).returning();
    expect(await updateClient(b.id, { ...card, phone: "+77020000009" })).toMatchObject({ ok: false, taken: { phone: "+77020000009", who: "Гүлдер, Бота", orders: 1 } });
    expect(await byPhone("+77015550001")).toMatchObject({ id: b.id }); // nothing changed before the yes

    expect(await updateClient(b.id, { ...card, phone: "+77020000009" }, true)).toMatchObject({ ok: true, merged: true, was: "+77015550001" });
    expect(await byPhone("+77020000009")).toMatchObject({ id: b.id, name: "B", company: "Гүлдер", clientType: "reseller", notes: "звонить вечером\nспрашивала белые" });
    expect(await db.select().from(s.clients).where(sql`id = ${lead}`)).toEqual([]);
    const mine = await db.select().from(s.orders).where(sql`client_id = ${b.id}`);
    expect(mine).toHaveLength(3);
    expect(mine.find((o) => o.id === moved.id)!.updatedAt).toEqual(old);
    expect(await texts(b.id)).toHaveLength(4);
  });
});

function ok<T extends { ok: boolean }>(r: T) {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r;
}
