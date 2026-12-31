// WhatsApp assistant (spec §19): a sales manager acting by the situations in assistant/restrictions.md. It answers from the
// knowledge base and books the order; prices, stock and orders come from the CRM services, the model only talks.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { and, desc, eq, gt, inArray, isNull, lte, notInArray, sql } from "drizzle-orm";
import type { ResponseInputItem } from "openai/resources/responses/responses";
import { db } from "@/db";
import { assistantRuns, clients, conversations, messages, orderItems, orders, products, type RunStep } from "@/db/schema";
import { chatAllowed, messaging, type MessagingProvider } from "@/integrations/messaging";
import { DEFAULT_EFFORT, DEFAULT_MODEL, EFFORTS, respond, type Effort, type Model, type Tool } from "@/integrations/openai";
import { toCsv } from "@/lib/csv";
import { inTurn } from "@/lib/inturn";
import { addDays, almatyDay, dm, dmhm, dmyhm, numbered, prettyPhone, tenge } from "@/lib/format";
import { num, obj, str } from "@/lib/json";
import { balanceOf, dueOf, holdEnd } from "@/lib/board";
import { computeQuote, type ProductOpt } from "@/lib/quote";
import { balanceDue, doublePrice, negotiableFrom, prepayDiscountTerms, whiteEvery } from "@/lib/settings";
import { STATUS_LABEL } from "@/lib/status";
import { BOT_GREETING, BOT_GREETING_KZ } from "@/lib/templates";
import { currentSeason, productOpts, seasonRules, tulips, type Season } from "./catalog";
import { mutedByMessage, sendDraft, type Inbound } from "./messages";
import { notifyManager, handoffAlert, techAlert, waitAlert } from "./notify";
import { markPayReady, paidSql, setPrepaymentPct } from "./orders";
import { createPrefill, createSiteOrder, seasonCurrent } from "./public";
import { COLORS, readState, saveState, type Color } from "./settings";

// clients send two or three messages in a row: one answer to all of them; on prod they add the next one 11–14 s later (16.12.2026)
const SETTLE_MS = 15_000;
const MAX_STEPS = 6;
const ANSWERED = ["text", "image", "audio", "video", "document"]; // a client writing; calls and system notes get no answer
// who takes over from the bot (call 14.12.2026: Гульзира, not Татьяна); restrictions.md and knowledge.md name her in words
const MANAGER = { who: "менеджер Гульзира", to: "менеджеру Гульзире" };
const FOLLOW_UP_HOURS = [10, 19]; // Almaty: the bot writes first only in working hours
const WAIT_ALERT_MIN = 15; // a client waits this long in the manager's chat: a Telegram alert (16.12.2026)
const TAKE_OVER_MIN = 45; // and this long: the bot answers itself
const ALERT_HOURS = [9, 19]; // Almaty: the managers' day; at night only the bot picks the chat up

export const MODES = ["off", "draft", "auto"] as const;
export type AssistantSettings = { mode: (typeof MODES)[number]; model: string; effort: Effort };

type Ctx = {
  season: Season;
  mode: "draft" | "auto";
  clientId: string;
  conversationId: string;
  phone: string;
  acted: boolean;
  greet: { text: string; first: boolean } | null; // the CRM's hello before the bot's text
  followUp: string | null; // the bot writes first: what it agreed to come back to
  takeOver: boolean; // the manager left the client's messages unanswered: the bot answers in her chat
};
type Args = Record<string, unknown>;

// ——— tools: strict JSON schemas (every field required, null = not known) ———

const object = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const nullable = (type: string, description: string) => ({ type: [type, "null"], description });
const ITEMS = {
  type: "array",
  description: "Состав: product — товар из stock_and_prices как там написан («09 Strong Love») или только его номер («09»), packs — пачек",
  items: object({ product: { type: "string" }, packs: { type: "integer" } }),
};
const PCT = { type: "integer", description: "% предоплаты: от 40 до 100, шаг 10" };

const TOOLS: Tool[] = [
  {
    name: "stock_and_prices",
    description:
      "Наличие по товарам словами (много / мало / нет): product — товар (обычно сорт) с номером по каталогу: «09 Strong Love», клиент может назвать сорт номером; color и type — его цвет и тип, varieties — его сорта, если их несколько. Цена за штуку на сегодня при предоплате 40, 60, 80 и 100 %.",
    parameters: object({}),
  },
  {
    name: "calculate",
    description: "Точный расчёт заказа по сетке цен CRM: строки, итог, предоплата и problems (минимум, наличие, дата, % предоплаты). Сводку клиенту строй только по нему.",
    parameters: object({
      items: ITEMS,
      prepaymentPct: PCT,
      pickupDate: nullable("string", "дата вывоза ГГГГ-ММ-ДД, если уже известна"),
    }),
  },
  {
    name: "update_client",
    description: "Сохранить, как обращаться к клиенту и его магазин или компанию — сразу, как узнал. null — не менять.",
    parameters: object({ name: nullable("string", "как обращаться"), company: nullable("string", "магазин или компания") }),
  },
  {
    name: "create_order",
    description: "Оформить заказ — только после того, как клиент подтвердил сводку («да»). Клиенту сразу уйдёт подтверждение с номером заказа.",
    parameters: object({
      items: ITEMS,
      prepaymentPct: PCT,
      pickupDate: nullable("string", "дата вывоза ГГГГ-ММ-ДД"),
      pickupTime: nullable("string", "время вывоза ЧЧ:ММ"),
      pickupMethod: { type: "string", enum: ["self_pickup", "delivery"], description: "самовывоз с теплицы или доставка (её обсуждает менеджер отдельно, цену не называть)" },
      legalType: { type: "string", enum: ["person", "ip", "too"], description: "на кого заказ: физическое лицо, ИП или ТОО" },
      orgName: nullable("string", "название ИП или ТОО; для физического лица null"),
      comment: nullable("string", "пожелания по сортам и прочее для менеджера"),
    }),
  },
  { name: "order_link", description: "Ссылка на каталог с фото, где клиент соберёт заказ сам; его контакты подставятся. Если клиент замолчит, завтра бот сам спросит, получилось ли.", parameters: object({}) },
  {
    name: "ready_to_pay",
    description:
      "Клиент готов внести предоплату по уже оформленному заказу из контекста: отметить заказ для менеджера, он выставит счёт Kaspi на номер клиента. Бот после этого отвечает дальше.",
    parameters: object({
      orderNumber: { type: "string", description: "номер заказа из контекста, восемь цифр через дефис, например 4829-1573" },
      prepaymentPct: nullable("integer", "% предоплаты, если клиент назвал другой: от 40 до 100, шаг 10; null — как в заказе"),
    }),
  },
  {
    name: "handoff",
    description:
      `Передать чат ${MANAGER.to}: скидки, доставка, сроки, просьба позвать человека, жалоба, изменение или отмена оформленного заказа, возврат, факт о хозяйстве, которого нет в базе знаний. Не для помощи с выбором, не для вопросов о цветах, ценах и заказе и не для предоплаты (ready_to_pay). После вызова отвечай на другие вопросы клиента как обычно: бот замолчит, когда менеджер напишет клиенту сам.`,
    parameters: object({ reason: { type: "string", description: "о чём клиент спрашивает — коротко, для менеджера" } }),
  },
  {
    name: "follow_up",
    description:
      "Написать клиенту снова, если он замолчит: «подумаю», «посоветуюсь», «отвечу послезавтра», «позже напишу». Один раз на паузу; не после отказа и не после handoff. Клиент напишет раньше — напоминание снимется само.",
    parameters: object({
      date: nullable("string", "когда написать, ГГГГ-ММ-ДД: день, который назвал клиент; null — завтра"),
      note: { type: "string", description: "о чём договорились и с чего продолжить — коротко, для себя" },
    }),
  },
];

const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();

// The model names products as stock_and_prices lists them; unknown names come back as problems
function lines(v: unknown, products: ProductOpt[]) {
  const unknown: string[] = [];
  const out = (Array.isArray(v) ? v : []).flatMap((i) => {
    const name = str(obj(i).product, 100);
    // by the name, «09 Strong Love» or the number alone: a client may write «09 — 5 пачек» (15.12.2026)
    const n = /^\d{1,3}$/.test(name.trim()) ? Number(name) : null;
    const p = products.find((x) => (n !== null ? x.number === n : [x.name, numbered(x.name, x.number)].some((v) => norm(v) === norm(name))));
    if (p) return [{ key: p.id, packs: num(obj(i).packs) }];
    unknown.push(`Нет товара «${name}». Есть: ${products.map((x) => numbered(x.name, x.number)).join(", ")}`);
    return [];
  });
  return { lines: out, unknown };
}

const day = (v: unknown) => {
  const s = str(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const at11 = (d: string) => new Date(`${d}T11:00:00+05:00`); // a follow-up goes at 11:00 Almaty that day
// the CRM's shortage text has numbers; the client hears only that there isn't that much
const wordsOnly = (s: string) => s.replace(/ — свободно \d+ пач\., запрошено \d+/g, ": столько нет в наличии");

const WORD = { many: "много", few: "мало", none: "нет" } as const;

const RUN: Record<string, (a: Args, c: Ctx) => Promise<unknown>> = {
  async stock_and_prices() {
    const sc = await seasonCurrent();
    if (!sc) return { error: `Сезона нет — передай вопрос ${MANAGER.to}` };
    const names = new Map((await tulips()).map((p) => [p.id, numbered(p.name, p.number)]));
    const today = almatyDay(new Date());
    const until = sc.priceGrid.map((g) => g.periodEnd).filter((e) => e >= today).sort()[0] ?? null; // today's period
    return {
      saleOpen: sc.season.saleOpen,
      // a product is a variety called by its name (12.12.2026): color and type say where it belongs
      products: sc.stock.map((x) => {
        const product = names.get(x.productId) ?? "";
        const varieties = x.varieties.some((v) => !product.endsWith(v)) ? { varieties: x.varieties } : {};
        return { product, color: COLORS[x.color as Color] ?? x.color, type: x.type === "double" ? "пионовидный" : "классический", ...varieties, stock: WORD[x.status as keyof typeof WORD] };
      }),
      // the classic's price by the whole order's size (27.11.2026); a double has its own, fixed (09.12.2026)
      pricePerStemToday: sc.priceGrid.filter((g) => g.periodEnd === until).map((g) => ({ fromStems: g.minStems, price: g.pricePerStem })),
      doublePricePerStem: sc.season.doublePrice || null,
      negotiableFromStems: sc.season.negotiableFrom || null,
    };
  },

  async calculate(a, c) {
    const products = await productOpts(c.season.id);
    const l = lines(a.items, products);
    const date = day(a.pickupDate);
    const pct = num(a.prepaymentPct);
    const s = c.season;
    const q = computeQuote({ lines: l.lines, products, rules: await seasonRules(s.id), settings: s.settings, today: almatyDay(new Date()), pct, date, pickupFrom: s.pickupFrom, pickupTo: s.pickupTo });
    return {
      lines: q.priced.lines.map((x) => ({ product: x.name, packs: x.qtyPacks, stems: x.qtyStems, pricePerStem: x.unitPrice, sum: x.lineTotal })),
      total: q.total,
      prepaymentPct: pct,
      prepayment: q.prepayment,
      rest: q.total - q.prepayment,
      restDue: balanceDue(s.settings), // the rest is paid by this day (call 14.12.2026); null — at pickup
      problems: [
        ...l.unknown,
        ...(a.pickupDate && !date ? ["Дата вывоза — в виде ГГГГ-ММ-ДД"] : []),
        ...q.problems,
        ...q.shortages.map(wordsOnly),
        ...(q.priced.missing ? [`Нет цены на сегодня — передай вопрос ${MANAGER.to}`] : []),
        ...(q.negotiable ? [`От ${negotiableFrom(s.settings)} шт цена договорная — заказ не оформляй, передай ${MANAGER.to} (handoff)`] : []),
      ],
    };
  },

  async update_client(a, c) {
    const set = { ...(str(a.name, 100) && { name: str(a.name, 100) }), ...(str(a.company, 150) && { company: str(a.company, 150) }) };
    if (!Object.keys(set).length) return { error: "Нечего сохранять" };
    await db.update(clients).set(set).where(eq(clients.id, c.clientId));
    return { saved: set };
  },

  // The site's path (createSiteOrder) with channel = whatsapp: the same checks, the same `booking` to the client
  async create_order(a, c) {
    const [cl] = await db.select({ name: clients.name, company: clients.company }).from(clients).where(eq(clients.id, c.clientId));
    const l = lines(a.items, await productOpts(c.season.id));
    const pickupDate = day(a.pickupDate);
    const pickupTime = str(a.pickupTime, 5);
    const legalType = a.legalType === "too" || a.legalType === "ip" ? a.legalType : "person";
    const orgName = str(a.orgName, 150).replace(/^(ТОО|ИП)\s*/i, "").replace(/^[«"“]+|[»"”]+$/g, ""); // the comment adds «ТОО «…»» itself
    const missing = [
      !cl.name && "имя (сохрани через update_client)",
      !l.lines.length && "состав",
      !pickupDate && "дата вывоза",
      !pickupTime && "время вывоза",
      legalType !== "person" && !orgName && "название ИП или ТОО",
    ].filter(Boolean);
    if (l.unknown.length || missing.length)
      return { error: [...l.unknown, missing.length ? `Не хватает: ${missing.join(", ")}` : ""].filter(Boolean).join(". ") + ". Заказ не оформлен — спроси у клиента." };
    const r = await createSiteOrder(
      {
        items: l.lines.map((x) => ({ productId: x.key, packs: x.packs })),
        prepaymentPct: num(a.prepaymentPct),
        pickupDate: pickupDate!,
        pickupSlot: pickupTime,
        pickupMethod: a.pickupMethod === "delivery" ? "delivery" : "self_pickup",
        storage: false, // no fridge (review 09.11.2026, С2)
        client: { company: cl.company ?? "", name: cl.name, phone: c.phone, legalType, bin: "", orgName },
        comment: str(a.comment, 1000),
        prefillToken: "",
      },
      "whatsapp",
    );
    if (!r.ok) return { error: `CRM не приняла заказ: ${wordsOnly(r.error)}. Объясни клиенту и попроси поправить.` };
    c.acted = true;
    return {
      orderNumber: r.orderNumber,
      total: r.total,
      prepayment: r.prepaymentAmount,
      status: r.holdUntil ? `бронь до ${dmhm(r.holdUntil)}` : "ждёт подтверждения менеджера",
      sent: r.repeat
        ? "Этот заказ клиент уже оформил несколько минут назад, второй не создан. Скажи коротко, что заказ уже оформлен, и назови номер"
        : "Клиенту уже ушло подтверждение с номером и составом — не повторяй его",
    };
  },

  async order_link(_, c) {
    const r = await createPrefill(c.phone);
    if (!r.ok) return { error: r.error };
    // gone quiet after the link: tomorrow the bot asks whether the order went through (Алиям 14.12.2026), unless a date is agreed
    if (!c.followUp)
      await db
        .update(conversations)
        .set({ followUpAt: at11(addDays(almatyDay(new Date()), 1)), followUpNote: "Давал ссылку на каталог: узнай, получилось ли оформить заказ, нужна ли помощь" })
        .where(and(eq(conversations.id, c.conversationId), isNull(conversations.followUpAt)));
    return { url: r.url };
  },

  async follow_up(a, c) {
    const today = almatyDay(new Date());
    const date = day(a.date) ?? addDays(today, 1);
    if (date <= today || date > addDays(today, 14)) return { error: "Дата — с завтрашнего дня и не дальше двух недель" };
    await db.update(conversations).set({ followUpAt: at11(date), followUpNote: str(a.note, 300) }).where(eq(conversations.id, c.conversationId));
    return { done: `Напишешь клиенту ${dm(date)}, если он не вернётся раньше. Скажи ему об этом коротко.` };
  },

  // The invoice is the manager's (10.12.2026): the bot only marks the order «клиент готов оплатить» on the board
  async ready_to_pay(a, c) {
    const typed = str(a.orderNumber, 20).trim().toUpperCase();
    const number = /^\d{4}[\s-]?\d{4}$/.test(typed) ? `${typed.slice(0, 4)}-${typed.slice(-4)}` : typed; // 48291573 or 4829 1573
    const [o] = await db
      .select({ id: orders.id, pct: orders.prepaymentPct })
      .from(orders)
      .where(and(eq(orders.clientId, c.clientId), eq(orders.number, number)));
    if (!o) return { error: "У клиента нет заказа с таким номером — номер возьми из контекста" };
    if (a.prepaymentPct != null && num(a.prepaymentPct) !== o.pct) {
      const r = await setPrepaymentPct(o.id, num(a.prepaymentPct), null);
      if (!r.ok) return { error: `${r.error}. Процент не изменён — назови клиенту причину или передай вопрос ${MANAGER.to} (handoff)` };
    }
    const r = await markPayReady(o.id);
    if (!r.ok) return { error: r.error };
    if (r.invoice) return { done: `Счёт Kaspi на ${tenge(r.invoice)} уже выставлен на номер клиента. Скажи, что его нужно оплатить в приложении Kaspi.` };
    return {
      done: `Менеджер увидит, что клиент готов внести предоплату ${tenge(r.due)}, ${r.status === "new" ? "подтвердит бронь и выставит" : "и выставит"} счёт Kaspi на номер клиента. Скажи это клиенту одной-двумя фразами: счёт придёт в приложение Kaspi, после оплаты придёт подтверждение.`,
    };
  },

  async handoff(a, c) {
    const reason = str(a.reason, 300) || "без причины";
    await db
      .update(conversations)
      .set({ handoffAt: new Date(), handoffReason: reason, followUpAt: null }) // the bot keeps answering the rest until the manager writes (Nikita 15.12.2026)
      .where(eq(conversations.id, c.conversationId));
    // the manager's note in the client card, «Ждут менеджера» on «Сегодня» and a Telegram alert (14.12.2026)
    const note = `${dmhm(new Date())} бот передал менеджеру: ${reason}`;
    await db
      .update(clients)
      .set({ notes: sql`concat_ws(E'\n', nullif(${clients.notes}, ''), ${note}::text)` })
      .where(eq(clients.id, c.clientId));
    console.log(`[assistant] handoff ${prettyPhone(c.phone)}: ${reason}`);
    const [cl] = await db.select({ id: clients.id, name: clients.name, company: clients.company, phone: clients.phone }).from(clients).where(eq(clients.id, c.clientId));
    await notifyManager("Бот передал чат", handoffAlert(cl, reason));
    c.acted = true;
    return { done: `Вопрос передан ${MANAGER.to}. Напиши клиенту одной фразой на его языке: «Ваш вопрос передан ${MANAGER.to} — она вам ответит». На другие вопросы клиента отвечай сам, как обычно.` };
  },
};

// result goes to the model; crash — the exception itself, for the journal only
async function tool(name: string, args: string, c: Ctx): Promise<{ result: unknown; crash?: string }> {
  const run = RUN[name];
  if (!run || (name === "create_order" && c.mode !== "auto")) return { result: { error: `Инструмент ${name} недоступен` } };
  try {
    return { result: await run(obj(JSON.parse(args)), c) };
  } catch (e) {
    console.error(`[assistant] ${name} failed:`, e);
    return { result: { error: `Сбой CRM — извинись и передай вопрос ${MANAGER.to} (handoff)` }, crash: e instanceof Error ? e.message : String(e) };
  }
}

// ——— the prompt: rules and knowledge, then the season's numbers; the same on every call ———

// Rules and knowledge are edited on «Настройки → Ассистент» and kept in app_state "assistant_prompt" (review 09.11.2026, К16):
// the next client message already gets the new text. Until a part is first saved there, it is assistant/<part>.md.
export const PROMPT_PARTS = ["restrictions", "knowledge"] as const;
export type PromptPart = (typeof PROMPT_PARTS)[number];

export async function promptText(part: PromptPart) {
  const v = (await readState("assistant_prompt"))[part];
  return typeof v === "string" ? v : readFileSync(path.join(process.cwd(), "assistant", `${part}.md`), "utf8");
}

export async function savePrompt(part: PromptPart, text: string) {
  const t = text.replace(/\r\n/g, "\n").trim();
  if (!t) return { ok: false as const, error: "Пустой текст бот не примет — напишите правила" };
  await saveState("assistant_prompt", { [part]: t });
  return { ok: true as const };
}

async function instructions(season: Season) {
  const s = season.settings;
  const facts = [
    `# Условия сезона «${season.name}» (настройки CRM)`,
    `- Пачка — ${s.pack_size} шт. Минимальный заказ — ${s.min_order_stems} шт ${s.min_order_scope === "total" ? "в сумме по заказу" : "каждого цвета"}.`,
    `- Предоплата — от ${s.prepayment_min_pct} до ${s.prepayment_max_pct} %, шаг ${s.prepayment_step} %.`,
    `- Без предоплаты бронь держится ${s.hold_days} дн. Цена фиксируется ${s.price_lock_on === "prepaid" ? "при предоплате" : "при подтверждении брони"}.`,
    `- Каждый заказ менеджер проверяет и подтверждает сам; до подтверждения товар не отложен.`,
    `- Цена за штуку одна при любой предоплате. ${doublePrice(s) ? `Пионовидные стоят ${doublePrice(s)} ₸ за штуку при любом объёме. Цена классических` : "Цена классических и пионовидных одна и"} зависит от размера всего заказа, классические и пионовидные считаются вместе: чем больше штук, тем ниже (сетка — stock_and_prices).${whiteEvery(s) ? ` Белые — только вместе с другими цветами: 1 пачка белых на каждые ${whiteEvery(s)} пачек заказа (${whiteEvery(s) * s.pack_size} шт), одни белые не продаём.` : ""}${negotiableFrom(s) ? ` От ${negotiableFrom(s)} шт цена договорная — это решает менеджер (handoff).` : ""}${prepayDiscountTerms(s).pct ? ` За 100 % предоплату не позже чем за ${prepayDiscountTerms(s).days} дн. до вывоза — скидка ${prepayDiscountTerms(s).pct} %.` : ""} Это важнее базы знаний.`,
    ...(balanceDue(s) ? [`- Остаток после предоплаты — до ${dm(balanceDue(s)!)}, не позже.`] : []),
    `- Пик — ${season.peakDate}. Выдача с ${season.pickupFrom} по ${season.pickupTo}, ${s.pickup_hours}${s.peak_hours_from ? `; с ${s.peak_hours_from} — ${s.pickup_hours_peak}` : ""}.`,
  ];
  return [await promptText("restrictions"), await promptText("knowledge"), facts.join("\n")].join("\n\n");
}

// Where the order's money stands, for the talk about the prepayment (10.12.2026)
function payState(o: Parameters<typeof dueOf>[0] & { invoice: number }, due: string | null) {
  const end = holdEnd(o);
  const hold = end ? `, бронь до ${dmhm(end)}` : o.paid > 0 ? `, оплачено ${tenge(o.paid)}, бронь не снимется` : "";
  if (o.status === "new") return `предоплата ${o.prepaymentPct} % — ${tenge(dueOf(o))} не внесена, бронь ещё не подтверждена менеджером`;
  if (o.status !== "confirmed") return balanceOf(o) > 0 ? `оплачено ${tenge(o.paid)}, остаток ${tenge(balanceOf(o))} ${due ? `до ${dm(due)}` : "при получении"}` : "оплачен полностью";
  return o.invoice ? `счёт Kaspi на ${tenge(o.invoice)} выставлен, ждём оплату${hold}` : `предоплата ${o.prepaymentPct} % — ${o.paid > 0 ? "ещё " : ""}${tenge(dueOf(o))} не внесена${hold}`;
}

// What changes from chat to chat goes first in the input, after the cached instructions
async function context(c: Ctx) {
  const [cl] = await db.select({ name: clients.name, company: clients.company }).from(clients).where(eq(clients.id, c.clientId));
  const [conv] = await db.select({ handoff: conversations.handoffReason }).from(conversations).where(eq(conversations.id, c.conversationId));
  const list = await db
    .select({
      number: orders.number,
      status: orders.status,
      total: orders.total,
      pickupDate: orders.pickupDate,
      pickupTime: orders.pickupTime,
      prepaymentPct: orders.prepaymentPct,
      holdUntil: orders.holdUntil,
      paid: paidSql,
      invoice: sql<number>`coalesce((select sum(p.amount) from payments p where p.order_id = ${orders.id} and p.status = 'pending'), 0)::int`,
    })
    .from(orders)
    .where(and(eq(orders.clientId, c.clientId), eq(orders.seasonId, c.season.id), notInArray(orders.status, ["expired", "cancelled"])))
    .orderBy(desc(orders.createdAt))
    .limit(5);
  // bookings that ran out lately (the client got «Бронь снята», Nikita 15.12.2026): the bot can book the same again
  const lapsed = await db
    .select({ id: orders.id, number: orders.number })
    .from(orders)
    .where(
      and(
        eq(orders.clientId, c.clientId),
        eq(orders.seasonId, c.season.id),
        eq(orders.status, "expired"),
        isNull(orders.bouquets), // bouquets are the manager's
        gt(orders.holdUntil, new Date(Date.now() - 14 * 86_400_000)),
      ),
    )
    .orderBy(desc(orders.holdUntil))
    .limit(2);
  const lapsedItems = lapsed.length
    ? await db
        .select({ orderId: orderItems.orderId, name: products.name, number: products.number, packs: orderItems.qtyPacks })
        .from(orderItems)
        .innerJoin(products, eq(products.id, orderItems.productId))
        .where(inArray(orderItems.orderId, lapsed.map((o) => o.id)))
    : [];
  return [
    `Сегодня ${almatyDay(new Date())}.`,
    `Клиент: ${cl.name ? `имя — ${cl.name}` : "имя неизвестно"}, ${cl.company ? `магазин — ${cl.company}` : "магазин неизвестен"}. Телефон известен из чата.`,
    `Заказы клиента в этом сезоне: ${list.length ? list.map((o) => `${o.number} — ${STATUS_LABEL[o.status]}, ${tenge(o.total)}, ${payState(o, balanceDue(c.season.settings))}${o.pickupDate ? `, вывоз ${o.pickupDate}` : ""}`).join("; ") : "нет"}.`,
    lapsed.length
      ? `Снятые брони (предоплату не получили, цветы вернулись в продажу, клиенту написали «Бронь снята»): ${lapsed
          .map((o) => `${o.number} — ${lapsedItems.filter((i) => i.orderId === o.id).map((i) => `${numbered(i.name, i.number)} ${i.packs} пач.`).join(", ")}`)
          .join("; ")}. Хочет вернуть — посчитай тот же состав через calculate (наличие и цена сегодняшние) и после «да» оформи новый заказ; старый номер не возобновляется.`
      : "",
    // after a handoff the old question is the manager's: without this the bot hands it over again on every message (Алиям 15.12.2026)
    conv?.handoff
      ? `Раньше ты передал менеджеру вопрос клиента (${conv.handoff}). Он у менеджера: второй раз его не передавай и не пиши снова, что передал; спросит о нём ещё — скажи, что менеджер ответит. На другие вопросы отвечай сам, как обычно; handoff — только если этого требует новый вопрос.`
      : "",
    c.mode === "draft" ? `Режим черновиков: ответ сначала проверит менеджер, create_order недоступен — после «да» скажи, что ${MANAGER.who} оформит заказ по этой сводке и пришлёт подтверждение.` : "",
    c.greet?.first
      ? `Это первый ответ в чате: перед твоим текстом CRM сама поставит приветствие «${c.greet.text}». Не здоровайся и не представляйся. Клиент только поздоровался и ни о чём не спросил — верни пустой текст.`
      : c.greet
        ? `Сегодня ты ещё не писал клиенту: перед твоим текстом CRM сама поставит «${c.greet.text}». Не здоровайся. Клиент только поздоровался — спроси, чем помочь.`
        : "",
    c.followUp
      ? `Клиент замолчал, ты договорился написать ему снова: «${c.followUp}». Напиши первым одно короткое сообщение на языке клиента и продолжи разговор с этого места, без давления. Заказ уже оформлен, клиент отказался или писать не о чем — верни пустой текст.`
      : "",
    c.takeOver
      ? `С клиентом переписывался ${MANAGER.who}, но на последние сообщения клиента никто не ответил уже ${TAKE_OVER_MIN} минут. Ответь сам по истории переписки, как обычно. Ответа не нужно (спасибо, ок, смайлик) — верни пустой текст. Не пиши, что менеджер занят или не ответил.`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

// The chat as the model sees it: the client is `user`, everything from our side (Tatiana, the CRM, the bot) is `assistant`
async function history(conversationId: string): Promise<ResponseInputItem[]> {
  const rows = await db
    .select({ direction: messages.direction, text: messages.text })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), notInArray(messages.status, ["draft", "error"])))
    .orderBy(desc(messages.createdAt))
    .limit(30);
  return rows.reverse().map((r) => ({ role: r.direction === "in" ? "user" : "assistant", content: r.text }));
}

const KAZAKH = /[әғқңөұүһі]/i;

// The CRM's own hello before the bot's text (Алиям 14.12.2026): the full one at the chat's start, a short one with the name
// on a new Almaty day; in Kazakh when the client's last messages have Kazakh letters, so the answer isn't half Russian
async function greeting(conversationId: string, clientId: string, past: ResponseInputItem[]) {
  const [last] = await db
    .select({ at: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.direction, "out"), notInArray(messages.status, ["draft", "error"])))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (last && almatyDay(last.at) === almatyDay(new Date())) return null;
  const said = past.flatMap((x) => ("role" in x && x.role === "user" && typeof x.content === "string" ? [x.content] : [])).slice(-3);
  const kz = KAZAKH.test(said.join(" "));
  if (!last) return { text: kz ? BOT_GREETING_KZ : BOT_GREETING, first: true };
  const [cl] = await db.select({ name: clients.name }).from(clients).where(eq(clients.id, clientId));
  const name = cl?.name ? `, ${cl.name}` : "";
  return { text: kz ? `Сәлеметсіз бе${name}!` : `Здравствуйте${name}!`, first: false };
}

// Muted, or a newer client message arrived: that message's run answers them all
async function stale(m: Inbound) {
  const [r] = await db
    .select({
      mutedAt: conversations.assistantMutedAt,
      newer: sql<boolean>`exists (select 1 from messages n where n.conversation_id = ${m.conversationId} and n.direction = 'in'
        and n.created_at > (select created_at from messages where id = ${m.id}))`,
    })
    .from(conversations)
    .where(eq(conversations.id, m.conversationId));
  return r.mutedAt ? "чат выключен" : r.newer ? "клиент дописал — ответит следующее сообщение" : null;
}

type Run = typeof assistantRuns.$inferInsert;

// Why the bot stayed silent goes to the log and the journal: otherwise a muted chat looks like a broken bot
function silent(run: Run, why: string) {
  console.log(`[assistant] no answer: ${why}, conversation ${run.conversationId}`);
  Object.assign(run, { outcome: "silent", reason: why });
}

async function answer(text: string, m: Inbound, c: Ctx, provider: MessagingProvider, run: Run) {
  const said = text.trim().replace(/\*\*(.+?)\*\*/g, "*$1*"); // WhatsApp's bold is one star
  // a hello alone is sent only to open the chat; a new day's short one waits for the bot's text
  const body = said || c.greet?.first ? [c.greet?.text, said].filter(Boolean).join("\n\n") : "";
  if (!body) return silent(run, "модель не дала текста");
  const why = c.acted ? null : await stale(m); // after an order or a handoff the client hears about it anyway
  if (why) return silent(run, why);
  await db.delete(messages).where(and(eq(messages.conversationId, m.conversationId), eq(messages.status, "draft"))); // an older draft answered less
  const [draft] = await db
    .insert(messages)
    .values({ conversationId: m.conversationId, direction: "out", author: "assistant", text: body, status: "draft" })
    .returning({ id: messages.id });
  run.outcome = "draft";
  if (c.mode !== "auto") return;
  const sent = await sendDraft(draft.id, body, null, provider);
  Object.assign(run, sent.ok ? { outcome: "sent" } : { outcome: "error", reason: sent.error });
}

// A new client message (receiveWebhook) → an answer: a draft for the manager or, in `auto`, sent right away.
// Silent when the season's mode is off, the chat is muted, there is no OPENAI_API_KEY or the number isn't a test one.
// With followUp the bot writes first (followUps below): m is then the client's last message; with takeOver it answers in a chat
// the manager left unanswered (waitingClients below)
type ReplyDeps = { model?: Model; provider?: MessagingProvider; settleMs?: number; followUp?: string; takeOver?: boolean };
export async function replyTo(m: Inbound, deps: ReplyDeps = {}) {
  const { settleMs = SETTLE_MS } = deps;
  const [a, season] = await Promise.all([assistantSettings(), currentSeason()]);
  if (!season || a.mode === "off" || !process.env.OPENAI_API_KEY || !chatAllowed(m.chatId) || !ANSWERED.includes(m.type)) return;
  await new Promise((r) => setTimeout(r, settleMs));
  // one chat's answers go one after another, each seeing what the one before did: «Қашан?» sent while the bot was thinking got a second answer blind to the first (16.12.2026)
  await inTurn(`chat:${m.conversationId}`, () => reply(m, deps, a, season));
}

async function reply(m: Inbound, deps: ReplyDeps, a: AssistantSettings, season: Season) {
  const { model = respond, provider = messaging() } = deps;
  const mode = a.mode as Ctx["mode"];
  const started = Date.now();
  const prompt = await instructions(season);
  const steps: RunStep[] = [];
  const rules = createHash("sha256").update(prompt).digest("hex").slice(0, 8);
  const run: Run = { conversationId: m.conversationId, messageId: m.id, mode, model: a.model, effort: a.effort, rules, outcome: "silent", steps, ms: 0 };
  try {
    const why = await stale(m);
    if (why) return silent(run, why);
    const past = await history(m.conversationId);
    // the card's phone, not the chat's number: after a change of phone an order goes to the same client
    const [who] = await db
      .select({ id: clients.id, phone: clients.phone })
      .from(conversations)
      .innerJoin(clients, eq(clients.id, conversations.clientId))
      .where(eq(conversations.id, m.conversationId));
    const greet = await greeting(m.conversationId, who.id, past);
    const followUp = deps.followUp ?? null;
    const c: Ctx = { season, mode, clientId: who.id, conversationId: m.conversationId, phone: who.phone, acted: false, greet, followUp, takeOver: !!deps.takeOver };
    // one follow-up per pause: the one being sent can't book another
    const tools = TOOLS.filter((t) => (mode === "auto" || t.name !== "create_order") && !(followUp !== null && t.name === "follow_up"));
    const input: ResponseInputItem[] = [{ role: "developer", content: await context(c) }, ...past];
    for (let i = 0; i < MAX_STEPS; i++) {
      const t = Date.now();
      const r = await model({ model: a.model, effort: a.effort, instructions: prompt, input, tools });
      const step: RunStep = { ms: Date.now() - t, text: r.text, reasoning: r.reasoning, usage: r.usage, calls: [] };
      steps.push(step);
      input.push(...r.items);
      if (!r.calls.length) return await answer(r.text, m, c, provider, run);
      for (const call of r.calls) {
        const { result, crash } = await tool(call.name, call.arguments, c);
        step.calls.push({ name: call.name, args: call.arguments, result, ...(crash && { crash }) });
        input.push({ type: "function_call_output", call_id: call.callId, output: JSON.stringify(result) });
      }
    }
    console.error(`[assistant] no answer in ${MAX_STEPS} steps, conversation ${m.conversationId}`);
    Object.assign(run, { outcome: "error", reason: `нет ответа за ${MAX_STEPS} шагов` });
  } catch (e) {
    console.error(`[assistant] failed, conversation ${m.conversationId}:`, e);
    Object.assign(run, { outcome: "error", reason: e instanceof Error ? e.message : String(e) });
  } finally {
    await db
      .insert(assistantRuns)
      .values({ ...run, ms: Date.now() - started })
      .catch((e) => console.error(`[assistant] run not journaled, conversation ${m.conversationId}:`, e));
    if (run.outcome === "error") await techAlert("Бот", `не ответил клиенту: ${run.reason}. Журнал бота: «Настройки → Ассистент»`);
    else if (run.outcome !== "silent") await techAlert("Бот", null);
  }
}

// The 10-minute timer (instrumentation.ts): follow-ups that are due, in working hours. Each is taken off first, so it goes
// once even if two timers overlap; a muted chat (the manager or a handoff) loses its follow-up
export async function followUps(now = new Date(), deps: { model?: Model; provider?: MessagingProvider } = {}) {
  const hour = (now.getUTCHours() + 5) % 24; // Almaty is UTC+5 all year
  if (hour < FOLLOW_UP_HOURS[0] || hour >= FOLLOW_UP_HOURS[1]) return 0;
  const due = await db
    .update(conversations)
    .set({ followUpAt: null })
    .where(lte(conversations.followUpAt, now))
    .returning({ id: conversations.id, clientId: conversations.clientId, chatId: conversations.externalId, note: conversations.followUpNote, mutedAt: conversations.assistantMutedAt });
  let sent = 0;
  for (const f of due.filter((x) => !x.mutedAt)) {
    const [last] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.conversationId, f.id), eq(messages.direction, "in")))
      .orderBy(desc(messages.createdAt))
      .limit(1);
    if (!last) continue;
    await replyTo({ id: last.id, conversationId: f.id, clientId: f.clientId, chatId: f.chatId, type: "text" }, { ...deps, settleMs: 0, followUp: f.note || "продолжить разговор" });
    sent++;
  }
  return sent;
}

// The 10-minute timer: chats the manager took over (her message quieted the bot) where the client's messages hang unanswered
// (Nikita 16.12.2026). At 15 minutes, in the managers' day, a Telegram alert; at 45 the bot takes the chat back and answers.
// A chat quieted by «Выключить» in the client card gets the alert only. Waits over 12 hours are old news, left alone
export async function waitingClients(now = new Date(), deps: { model?: Model; provider?: MessagingProvider } = {}) {
  const at = sql`${now.toISOString()}::timestamptz`;
  const rows = await db.execute<{ id: string; client_id: string; chat_id: string; name: string; company: string | null; phone: string; waited: number; last: string; last_id: string; by_message: boolean }>(sql`
    select c.id, c.client_id, c.external_id as chat_id, cl.name, cl.company, cl.phone, w.waited, w.last, w.last_id,
      ${mutedByMessage(sql`c.id`, sql`c.assistant_muted_at`)} as by_message
    from conversations c
    join clients cl on cl.id = c.client_id
    cross join lateral (
      select floor(extract(epoch from ${at} - min(i.created_at)) / 60)::int as waited,
        (array_agg(i.text order by i.created_at desc))[1] as last, (array_agg(i.id order by i.created_at desc))[1] as last_id
      from messages i
      where i.conversation_id = c.id and i.direction = 'in' and i.created_at <= ${at}
        and i.created_at > coalesce((select max(o.created_at) from messages o where o.conversation_id = c.id and o.direction = 'out'
          and o.author in ('operator', 'assistant') and o.status not in ('draft', 'error')), '-infinity')
    ) w
    where c.assistant_muted_at is not null and w.waited between ${WAIT_ALERT_MIN} and 720`);
  const hour = (now.getUTCHours() + 5) % 24; // Almaty is UTC+5 all year
  let took = 0;
  for (const r of rows) {
    // the timer passes this 10-minute window once: one alert per wait
    if (r.waited < WAIT_ALERT_MIN + 10 && hour >= ALERT_HOURS[0] && hour < ALERT_HOURS[1])
      await notifyManager("Клиент ждёт ответа", waitAlert({ id: r.client_id, name: r.name, company: r.company, phone: r.phone }, r.waited, r.last, r.by_message ? TAKE_OVER_MIN : null));
    if (r.waited < TAKE_OVER_MIN || !r.by_message) continue;
    await db.update(conversations).set({ assistantMutedAt: null }).where(eq(conversations.id, r.id));
    await replyTo({ id: r.last_id, conversationId: r.id, clientId: r.client_id, chatId: r.chat_id, type: "text" }, { ...deps, settleMs: 0, takeOver: true });
    took++;
  }
  return took;
}

export const RUN_FILTERS = ["error", "silent", "handoff"] as const;
export type RunFilter = (typeof RUN_FILTERS)[number];

// The run journal, newest first: all chats on «Настройки → Ассистент» (with a filter), one client's in their card
export async function runLog({ clientId, only, limit = 50 }: { clientId?: string; only?: RunFilter; limit?: number }) {
  return db
    .select({ run: assistantRuns, clientId: clients.id, name: clients.name, company: clients.company, phone: clients.phone, message: messages.text })
    .from(assistantRuns)
    .innerJoin(messages, eq(messages.id, assistantRuns.messageId))
    .innerJoin(conversations, eq(conversations.id, assistantRuns.conversationId))
    .innerJoin(clients, eq(clients.id, conversations.clientId))
    .where(
      and(
        clientId ? eq(clients.id, clientId) : undefined,
        only === "handoff" ? sql`${assistantRuns.steps} @> ${JSON.stringify([{ calls: [{ name: "handoff" }] }])}::jsonb` : only ? eq(assistantRuns.outcome, only) : undefined,
      ),
    )
    .orderBy(desc(assistantRuns.createdAt))
    .limit(limit);
}

const OUTCOME = { sent: "ответил", draft: "черновик", silent: "промолчал", error: "ошибка" } as const;

// «Выгрузить в Excel» under the journal (review 09.11.2026, К15): one row per run, the client's message and the bot's answer side by side
export function runsCsv(rows: Awaited<ReturnType<typeof runLog>>) {
  return toCsv(
    ["Дата", "Клиент", "Телефон", "Сообщение клиента", "Итог", "Почему", "Инструменты", "Ответ бота", "Модель", "Режим", "Секунд"],
    rows.map(({ run, ...r }) => [
      dmyhm(run.createdAt),
      r.company || r.name,
      prettyPhone(r.phone),
      r.message,
      OUTCOME[run.outcome],
      run.reason,
      run.steps.flatMap((s) => s.calls.map((c) => c.name)).join(", "),
      run.steps.map((s) => s.text).filter(Boolean).join("\n"),
      run.effort ? `${run.model}/${run.effort}` : run.model,
      run.mode,
      (run.ms / 1000).toFixed(1).replace(".", ","),
    ]),
  );
}

// «Настройки → Ассистент»: off / draft / auto, the model and its reasoning effort (app_state "assistant")
export async function assistantSettings(): Promise<AssistantSettings> {
  const v = await readState("assistant");
  return {
    mode: MODES.find((x) => x === v.mode) ?? "off",
    model: str(v.model, 100) || DEFAULT_MODEL,
    effort: EFFORTS.find((x) => x === v.effort) ?? DEFAULT_EFFORT,
  };
}

// Saving asks the model one short question: a model or an effort OpenAI refuses would otherwise leave the bot silent unseen
export async function saveAssistantSettings(s: AssistantSettings, model: Model = respond) {
  if (!/^[\w.:-]{2,100}$/.test(s.model)) return { ok: false as const, error: "Модель — название из списка OpenAI" };
  if (process.env.OPENAI_API_KEY)
    try {
      await model({ model: s.model, effort: s.effort, instructions: "Ответь одним словом.", input: [{ role: "user", content: "Проверка связи" }], tools: [] });
    } catch (e) {
      return { ok: false as const, error: `OpenAI не принял ${s.model}${s.effort ? ` с размышлением «${s.effort}»` : ""}: ${e instanceof Error ? e.message : e}` };
    }
  else if (s.mode !== "off") return { ok: false as const, error: "Нет OPENAI_API_KEY — ассистент не сможет отвечать" };
  await saveState("assistant", s);
  return { ok: true as const, checked: !!process.env.OPENAI_API_KEY };
}
