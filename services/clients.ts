// Clients of spec §5.6: the base with filters, the card, adding and importing, «брали в прошлом сезоне, в этом не заказывали»
import { and, asc, desc, eq, ilike, inArray, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { assistantRuns, clients, conversations, messages, orderItems, orders, products, seasons } from "@/db/schema";
import { almatyDay, normalizeEmail, normalizePhone, PHONE_ERROR, prettyPhone } from "@/lib/format";
import { toXlsx } from "@/lib/xlsx";
import type { Season } from "./catalog";
import { packsSql } from "./orders";

export const CLIENT_TYPES = {
  new: "Новый", // who wrote to WhatsApp or ordered on the site first; the manager sets the real type later (Алиям 17.12.2026)
  flower_shop: "Цветочный магазин",
  reseller: "Посредник", // was «Перекупщик» (Алиям 17.12.2026)
  landscaper: "Ландшафтный дизайнер",
  corporate: "Корпоративный клиент", // the two added by Алиям 16.12.2026
  greenhouse: "Тепличное хозяйство",
  private: "Частное лицо",
  other: "Другое",
} as const;
export type ClientType = keyof typeof CLIENT_TYPES;

export const CLIENT_SOURCES = { order: "из заказа", inbound_message: "написал в WhatsApp", import: "импорт", manual: "добавлен вручную" } as const;

// «Заказали в этом сезоне» / «без заказов»: a live order is anything but expired / cancelled
export const SEGMENTS = { season: "Заказали в этом сезоне", none: "Без заказов" } as const;
export type Segment = keyof typeof SEGMENTS;
// the list's order, the same in «Выгрузить» (Nikita 15.12.2026); name = by shop or name, the default
export const SORTS = { name: "По имени", spent: "По сумме", orders: "По числу заказов", last: "По последнему заказу", new: "Новые в базе" } as const;
export type Sort = keyof typeof SORTS;
export type ClientFilter = { q: string; type?: ClientType | null; seg?: Segment | null; seasonId?: string | null; sort?: Sort | null };

const live = sql`o.client_id = ${clients.id} and o.status not in ('expired', 'cancelled')`;

const byName = asc(sql`coalesce(nullif(${clients.company}, ''), nullif(${clients.name}, ''), ${clients.phone})`);

// The base: search by phone / name / shop, type and order filters; every client with their live orders and money
export async function clientList(f: ClientFilter, limit = 200) {
  const s = f.q.trim();
  const digits = s.replace(/\D/g, "");
  const spent = sql<number>`coalesce((select sum(o.total) from orders o where ${live}), 0)::int`;
  const count = sql<number>`(select count(*) from orders o where ${live})::int`;
  const last = sql<string | null>`(select max(o.created_at) from orders o where ${live})`;
  const order = {
    name: [byName],
    spent: [desc(spent), byName],
    orders: [desc(count), desc(spent), byName],
    last: [sql`${last} desc nulls last`, byName],
    new: [desc(clients.createdAt)],
  }[f.sort ?? "name"];
  return db
    .select({
      id: clients.id,
      name: clients.name,
      company: clients.company,
      phone: clients.phone,
      clientType: clients.clientType,
      source: clients.source,
      notes: clients.notes,
      createdAt: clients.createdAt,
      orders: count,
      spent,
      lastOrderAt: last,
    })
    .from(clients)
    .where(
      and(
        s ? or(ilike(clients.name, `%${s}%`), ilike(clients.company, `%${s}%`), digits.length >= 4 ? ilike(clients.phone, `%${digits}%`) : undefined) : undefined,
        f.type ? eq(clients.clientType, f.type) : undefined,
        f.seg === "season" && f.seasonId ? sql`exists (select 1 from orders o where ${live} and o.season_id = ${f.seasonId})` : undefined,
        f.seg === "none" ? sql`not exists (select 1 from orders o where ${live})` : undefined,
      ),
    )
    .orderBy(...order)
    .limit(limit); // shortcut: the screen shows the first 200 in this order, search narrows; page it past a few thousand clients
}

export type ClientInput = { phone: string; name: string; company: string; clientType: ClientType; notes: string };

// «+ Клиент»: by hand; a known phone is not a second client
export async function createClient(c: ClientInput) {
  const phone = normalizePhone(c.phone);
  if (!phone) return { ok: false as const, error: PHONE_ERROR };
  const [row] = await db
    .insert(clients)
    .values({ phone, name: c.name.trim(), company: c.company.trim() || null, clientType: c.clientType, notes: c.notes.trim(), source: "manual" })
    .onConflictDoNothing({ target: clients.phone })
    .returning({ id: clients.id });
  if (row) return { ok: true as const, id: row.id };
  const [known] = await db.select({ id: clients.id }).from(clients).where(eq(clients.phone, phone));
  return { ok: false as const, error: "Клиент с этим телефоном уже есть", id: known.id };
}

// «Удалить клиента» (16.12.2026: numbers that sent service codes): only one without orders, the orders keep their client;
// the chat and the bot's runs go with them
export async function deleteClient(id: string) {
  return db.transaction(async (tx) => {
    const [order] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.clientId, id)).limit(1);
    if (order) return { ok: false as const, error: "У клиента есть заказы: такого клиента не удалить" };
    const chats = tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.clientId, id));
    await tx.delete(assistantRuns).where(inArray(assistantRuns.conversationId, chats));
    await tx.delete(messages).where(inArray(messages.conversationId, chats));
    await tx.delete(conversations).where(eq(conversations.clientId, id));
    const [gone] = await tx.delete(clients).where(eq(clients.id, id)).returning({ phone: clients.phone });
    return gone ? { ok: true as const, phone: gone.phone } : { ok: false as const, error: "Клиент не найден" };
  });
}

// The import (17.12.2026: Алиям fills the template or brings any table): a header row names the columns, in any order,
// by the template's heads or their usual other names; a column the CRM has no field for (№, ИИН, адрес…) is left out.
// Checked in this order: «Контактный телефон» is a phone, «Название магазина» a shop
export const IMPORT_FIELDS = {
  phone: { head: "Телефон", also: "Номер, Тел., WhatsApp", re: /телефон|^тел(?![а-я])|phone|номер|whatsapp|ватсап|вотсап|сотов|^моб/ },
  email: { head: "Email", also: "Почта, E-mail", re: /mail|почт/ },
  company: { head: "Магазин / компания", also: "Магазин, Компания, Организация", re: /магазин|компан|организац|фирм|company|shop/ },
  clientType: { head: "Тип", also: "Тип клиента, Категория", re: /^тип|категор|type/ },
  notes: { head: "Заметки", also: "Примечание, Комментарий", re: /замет|примеч|коммент|note/ },
  name: { head: "Имя", also: "ФИО, Клиент, Контактное лицо, Наименование", re: /фио|имя|^клиент|контакт|наименован|name/ },
} as const;
type ImportField = keyof typeof IMPORT_FIELDS;
const plain = (s: string) => s.trim().toLowerCase().replace(/ё/g, "е");
const fieldOf = (head: string) => (Object.keys(IMPORT_FIELDS) as ImportField[]).find((f) => head.trim() && IMPORT_FIELDS[f].re.test(plain(head)));
// «Цветочный магазин» in any case → flower_shop; the old «Перекупщик» too. Anything else (as «Физ. лицо») → «Новый»
const TYPE_BY_LABEL = new Map<string, ClientType>([...Object.entries(CLIENT_TYPES).map(([k, v]) => [plain(v), k as ClientType] as const), ["перекупщик", "reseller"]]);

const PHONE_IN_TEXT = /(?<!\d)(?:(?:\+?7|8)[\s()-]*\d(?:[\s()-]*\d){9}|\+[1-689](?:[\s()-]*\d){9,14})(?!\d)/;
const cellsOf = (line: string) =>
  line
    .split(line.includes("\t") ? "\t" : line.includes(";") ? ";" : ",")
    .map((x) => x.trim().replace(/^"|"$/g, "").trim()); // empty cells keep their place: «телефон;;магазин»
// a pasted table (Excel, Google Sheets, a phone's notes) or a CSV: one row per line
export const textTable = (text: string) => text.split(/\r?\n/).map(cellsOf);

export type ImportRow = { phone: string; name: string; company: string; email: string | null; clientType: ClientType | null; notes: string };

// One client per row with a phone. Under a header row (two known heads or more, no phone) the cells go by
// their columns; without one, the phone sits in any column and the name and shop follow in the order they come.
// The phone is looked for in its column, then in every cell: in the 1C list it sits under «БИН/ИИН»
export function parseClients(table: string[][]) {
  const rows: ImportRow[] = [];
  let skipped = 0;
  let cols: Partial<Record<ImportField, number>> | null = null;
  let columns = ""; // what the header row was read as, for the result line
  for (const raw of table) {
    const cells = raw.map((x) => x.trim());
    if (!cells.some(Boolean)) continue;
    let phone = normalizePhone(cells[cols?.phone ?? -1] ?? "") ?? cells.map(normalizePhone).find(Boolean) ?? null;
    const whole = !!phone;
    if (!phone) {
      // «Айгуль +7 777 123 45 67»: the number inside a cell, the rest of the cell stays
      const at = cells.findIndex((x) => PHONE_IN_TEXT.test(x));
      if (at >= 0) {
        const m = PHONE_IN_TEXT.exec(cells[at])!;
        phone = normalizePhone(m[0]);
        cells[at] = cells[at].replace(m[0], "").trim();
      }
    }
    if (!phone) {
      const found = cells.map(fieldOf);
      if (new Set(found.filter(Boolean)).size < 2) {
        skipped++; // a title, a group line («Клиент») or a line without a phone
        continue;
      }
      const c: Partial<Record<ImportField, number>> = {};
      for (const [i, f] of found.entries()) if (f && c[f] === undefined) c[f] = i; // two «Телефон» columns: the first
      cols = c;
      const used = (Object.entries(c) as [ImportField, number][]).map(([f, i]) => (cells[i] === IMPORT_FIELDS[f].head ? cells[i] : `${cells[i]} → ${IMPORT_FIELDS[f].head}`));
      const unused = cells.filter((h, i) => h && !Object.values(c).includes(i));
      columns = `Колонки: ${used.join(", ")}${unused.length ? `; не взяли: ${unused.join(", ")}` : ""}`;
      continue;
    }
    if (!cols) {
      const [name = "", company = ""] = whole ? cells.filter((x) => normalizePhone(x) !== phone) : cells;
      rows.push({ phone, name: name.slice(0, 100), company: company.slice(0, 150), email: null, clientType: null, notes: "" });
      continue;
    }
    const c = cols;
    const get = (f: ImportField) => cells[c[f] ?? -1] ?? "";
    rows.push({
      phone,
      name: get("name").slice(0, 100),
      company: get("company").slice(0, 150),
      email: normalizeEmail(get("email")) ?? null, // not an address → none
      clientType: TYPE_BY_LABEL.get(plain(get("clientType"))) ?? null,
      notes: get("notes").slice(0, 2000),
    });
  }
  return { rows, skipped, columns };
}

// New phones come in whole («Новый» without a known type); a known phone only gets its empty fields filled and its type
// set while it is «Новый»: Tatiana's data stays
export async function importClients(table: string[][]) {
  const { rows, skipped, columns } = parseClients(table);
  if (!rows.length) return { ok: false as const, error: "Не нашли ни одного телефона — проверьте файл или текст: +7 и 10 цифр, номера других стран с «+»" };
  let added = 0;
  let updated = 0;
  for (const r of rows) {
    const [row] = await db
      .insert(clients)
      .values({ phone: r.phone, name: r.name, company: r.company || null, email: r.email, clientType: r.clientType ?? "new", notes: r.notes, source: "import" })
      .onConflictDoUpdate({
        target: clients.phone,
        set: {
          name: sql`coalesce(nullif(${clients.name}, ''), excluded.name)`,
          company: sql`coalesce(nullif(${clients.company}, ''), excluded.company)`,
          email: sql`coalesce(${clients.email}, excluded.email)`,
          notes: sql`case when ${clients.notes} = '' then excluded.notes else ${clients.notes} end`,
          clientType: sql`case when ${clients.clientType} = 'new' then excluded.client_type else ${clients.clientType} end`,
        },
        setWhere: sql`(${clients.name} = '' and excluded.name <> '') or (coalesce(${clients.company}, '') = '' and excluded.company is not null)
          or (${clients.email} is null and excluded.email is not null) or (${clients.notes} = '' and excluded.notes <> '')
          or (${clients.clientType} = 'new' and excluded.client_type <> 'new')`,
      })
      .returning({ fresh: sql<boolean>`xmax = 0` });
    if (row?.fresh) added++;
    else if (row) updated++;
  }
  return { ok: true as const, added, updated, same: rows.length - added - updated, skipped, columns };
}

// «Скачать шаблон»: the heads the import reads, «Тип» as a dropdown of the CRM's types
export function clientsTemplate() {
  const f = IMPORT_FIELDS;
  return toXlsx(
    "Клиенты",
    [
      { head: f.phone.head, width: 18 },
      { head: f.name.head, width: 22 },
      { head: f.company.head, width: 26 },
      { head: f.clientType.head, width: 24, list: Object.values(CLIENT_TYPES) },
      { head: f.email.head, width: 24 },
      { head: f.notes.head, width: 50, kind: "wrap" },
    ],
    [],
  );
}

// «Выгрузить»: the same list as on screen, an Excel sheet to read and filter (Nikita 16.12.2026: the CSV opened plain)
export function clientsXlsx(rows: Awaited<ReturnType<typeof clientList>>) {
  const day = (d: Date | string | null) => (d ? almatyDay(new Date(d)) : null);
  return toXlsx(
    "Клиенты",
    [
      { head: "Телефон", width: 18 },
      { head: "Имя", width: 20 },
      { head: "Магазин / компания", width: 26 },
      { head: "Тип", width: 22 },
      { head: "Заказов", width: 10, kind: "int" },
      { head: "Сумма заказов", width: 15, kind: "money" },
      { head: "Последний заказ", width: 16, kind: "date" },
      { head: "Откуда", width: 20 },
      { head: "В базе с", width: 12, kind: "date" },
      { head: "Заметки", width: 50, kind: "wrap" },
    ],
    rows.map((r) => [prettyPhone(r.phone), r.name, r.company, CLIENT_TYPES[r.clientType], r.orders, r.spent, day(r.lastOrderAt), CLIENT_SOURCES[r.source], day(r.createdAt), r.notes]),
  );
}

export async function previousSeason(cur: Season) {
  const [s] = await db.select().from(seasons).where(lt(seasons.peakDate, cur.peakDate)).orderBy(desc(seasons.peakDate)).limit(1);
  return s ?? null;
}

// clientId → "Красный классический 10 пач., …": what each client took (issued orders) in the season
export async function tookIn(seasonId: string, clientIds?: string[]) {
  const rows = await db
    .select({ clientId: orders.clientId, name: products.name, packs: sql<number>`sum(${orderItems.qtyPacks})::int` })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .innerJoin(products, eq(products.id, sql`coalesce(${orderItems.substituteProductId}, ${orderItems.productId})`))
    .where(and(eq(orders.seasonId, seasonId), eq(orders.status, "issued"), clientIds ? inArray(orders.clientId, clientIds) : undefined))
    .groupBy(orders.clientId, products.name, products.sortOrder)
    .orderBy(asc(products.sortOrder));
  const m = new Map<string, string>();
  for (const r of rows) m.set(r.clientId, [m.get(r.clientId), `${r.name} ${r.packs} пач.`].filter(Boolean).join(", "));
  return m;
}

// Took flowers last season, no live order (anything but expired / cancelled) this season; with the last season_open sent
export async function lapsedClients(cur: Season) {
  const prev = await previousSeason(cur);
  const took = prev ? await tookIn(prev.id) : new Map<string, string>();
  if (!took.size) return { prev, rows: [] };
  const rows = await db
    .select({
      id: clients.id,
      name: clients.name,
      company: clients.company,
      phone: clients.phone,
      writtenAt: sql<string | null>`(select max(m.created_at) from messages m join conversations c on c.id = m.conversation_id
        where c.client_id = clients.id and m.template_key = 'season_open' and m.status <> 'error')`,
    })
    .from(clients)
    .where(
      and(
        inArray(clients.id, [...took.keys()]),
        sql`not exists (select 1 from orders o where o.client_id = ${clients.id} and o.season_id = ${cur.id} and o.status not in ('expired', 'cancelled'))`,
      ),
    )
    .orderBy(byName);
  return { prev, rows: rows.map((r) => ({ ...r, took: took.get(r.id)! })) };
}

export async function clientCard(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [client] = await db.select().from(clients).where(eq(clients.id, id));
  if (!client) return null;
  const list = await db
    .select({ id: orders.id, number: orders.number, status: orders.status, total: orders.total, packs: packsSql, bouquets: orders.bouquets, seasonId: seasons.id, season: seasons.name })
    .from(orders)
    .innerJoin(seasons, eq(seasons.id, orders.seasonId))
    .where(eq(orders.clientId, id))
    .orderBy(desc(seasons.peakDate), desc(orders.createdAt));
  return { client, orders: list };
}

// The card's form. A new phone (Nikita 31.12.2026: ordered with one number, uses another) keeps the orders and the chats: they
// hang on the client. When the new number is another card's already (the client ordered with one and writes from the other),
// `taken` says whose, and with `merge` that card goes into this one: what is filled in here wins
export async function updateClient(
  id: string,
  { phone: typed, ...patch }: { phone?: string; name: string; company: string; email: string; clientType: ClientType; notes: string },
  merge = false,
) {
  const email = normalizeEmail(patch.email);
  if (email === undefined) return { ok: false as const, error: "Почта: проверьте адрес, например name@mail.kz" };
  const phone = typed === undefined ? undefined : normalizePhone(typed);
  if (phone === null) return { ok: false as const, error: PHONE_ERROR };
  return db.transaction(async (tx) => {
    const [me] = await tx.select().from(clients).where(eq(clients.id, id)).for("update");
    if (!me) return { ok: false as const, error: "Клиент не найден" };
    const set = { ...patch, company: patch.company || null, email, phone: phone ?? me.phone };
    const [other] = set.phone === me.phone ? [] : await tx.select().from(clients).where(eq(clients.phone, set.phone)).for("update");
    if (other && !merge) {
      const n = await tx.$count(orders, eq(orders.clientId, other.id));
      return { ok: false as const, error: "Этот номер уже у другого клиента", taken: { phone: other.phone, who: [other.company, other.name].filter(Boolean).join(", "), orders: n } };
    }
    if (other) {
      // updated_at stays: «Новый» on the board compares it with the client's last message
      await tx.update(orders).set({ clientId: id, updatedAt: sql`${orders.updatedAt}` }).where(eq(orders.clientId, other.id));
      await tx.update(conversations).set({ clientId: id }).where(eq(conversations.clientId, other.id));
      await tx.delete(clients).where(eq(clients.id, other.id));
      set.name ||= other.name;
      set.company ||= other.company;
      set.email ??= other.email;
      set.notes = [set.notes, other.notes].filter(Boolean).join("\n");
      if (set.clientType === "new") set.clientType = other.clientType;
    }
    await tx.update(clients).set(set).where(eq(clients.id, id));
    return { ok: true as const, merged: !!other, was: set.phone === me.phone ? null : me.phone, phone: set.phone };
  });
}
