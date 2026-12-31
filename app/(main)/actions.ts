"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser, type User } from "@/lib/auth";
import { dm, kaspiPhone, prettyPhone } from "@/lib/format";
import { day, hm, int, oneOf, str, uuid, type FormState } from "@/lib/form";
import { messaging } from "@/integrations/messaging";
import { CLIENT_TYPES, updateClient, type ClientType } from "@/services/clients";
import { closeLead, deleteDraft, sendDraft, sendMessage, setAssistantMuted, unmuteAll } from "@/services/messages";
import { STATUS_LABEL } from "@/lib/status";
import { sendConfirmation } from "@/services/confirmations";
import * as o from "@/services/orders";
import { createPrefill } from "@/services/public";
import { logged } from "@/services/journal";

const actorOf = (u: User): o.Actor => ({ id: u.id, role: u.role });
const reply = (r: { ok: boolean; error?: string }, ok: string): FormState => (r.ok ? (refresh(), { ok }) : { error: r.error });
const METHODS = ["kaspi_qr", "kaspi_transfer", "kaspi_invoice", "cash", "bank_transfer"] as const;
// the payment window (Алиям 17.12.2026): datetime-local in Almaty time, Kazakhstan is UTC+5 all year; empty = now
const paidAtOf = (fd: FormData) => {
  const v = str(fd, "paidAt", 20);
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) ? new Date(`${v}:00+05:00`) : undefined;
};
// the receipt's file as the browser sent it (already shrunk there if a photo); type and size are checked in services/orders
const receiptOf = async (fd: FormData): Promise<o.Receipt | null> => {
  const f = fd.get("receipt");
  if (!(f instanceof File) || !f.size) return null;
  if (f.size > o.RECEIPT_MAX) return { name: f.name, type: f.type, data: Buffer.alloc(o.RECEIPT_MAX + 1) }; // refused there with the size text
  return { name: f.name, type: f.type, data: Buffer.from(await f.arrayBuffer()) };
};
// «Договорная цена»: an empty field = by the grid; NaN is refused in services/orders
const agreedOf = (fd: FormData) => ({ classic: str(fd, "agreedClassic") ? int(fd, "agreedClassic") : null, double: str(fd, "agreedDouble") ? int(fd, "agreedDouble") : null });
const noOrder: FormState = { error: "Заказ не найден" };
// The texts say where the card went: they pop up over the board and «Выдача» after the card leaves (review 09.11.2026, К22)
const CLOSED = "он в колонке «Отменён» на доске";
const movedIf = (before?: string, after?: keyof typeof STATUS_LABEL) => (after && after !== before ? `, заказ перемещён в «${STATUS_LABEL[after]}»` : "");

// "id:packs,id:packs" from the lines editor
const parseLines = (s: string) =>
  s
    .split(",")
    .filter(Boolean)
    .map((part) => {
      const [productId, packs] = part.split(":");
      return { productId, qtyPacks: Number(packs) };
    })
    .filter((l) => /^[0-9a-f-]{36}$/i.test(l.productId));

// «Вручную»: the button pressed says how the order starts (review 09.11.2026, К28); no button, no order
export const createOrderAction = logged("Заказ вручную", async (_: FormState, fd: FormData): Promise<FormState> => {
  const user = await requireUser();
  const start = str(fd, "start");
  if (start !== "hold" && start !== "invoice" && start !== "paid") return { error: "Выберите: бронь, наличные или счёт Kaspi" };
  // the same lines a site order carries in its comment (call 14.12.2026): who the invoice is for and the Kaspi number
  const kaspi = fd.has("kaspiPhone") ? kaspiPhone(str(fd, "kaspiPhone", 30)) : undefined;
  if (kaspi === null) return { error: "Номер для счёта Kaspi: +7 и 10 цифр" };
  const company = str(fd, "company", 150);
  const legal = fd.get("legal") === "legal";
  if (legal && !company) return { error: "Юр. лицо: укажите название компании" };
  const r = await o.createOrder(
    {
      phone: str(fd, "phone", 30),
      name: str(fd, "name", 100),
      company,
      email: str(fd, "email", 200), // not required since the call of 14.12.2026: the confirmation also goes by WhatsApp
      clientType: oneOf(fd, "clientType", Object.keys(CLIENT_TYPES) as ClientType[], "flower_shop"),
      lines: parseLines(str(fd, "lines", 2000)),
      pct: int(fd, "pct"),
      pickupDate: day(fd, "pickupDate"),
      pickupTime: hm(fd, "pickupTime"),
      pickupMethod: oneOf(fd, "pickupMethod", ["self_pickup", "delivery"], "self_pickup"),
      storage: false, // no fridge (review 09.11.2026, С2)
      commentClient: [legal ? `Счёт на юр. лицо «${company}»` : "Счёт на физ. лицо", kaspi && `Счёт Kaspi на номер ${kaspi}`, str(fd, "commentClient", 2000)]
        .filter(Boolean)
        .join("\n"),
      commentInternal: str(fd, "commentInternal", 2000),
      channel: oneOf(fd, "channel", ["whatsapp", "instagram", "telegram", "phone", "in_person", "site"], "whatsapp"),
      start,
      agreed: agreedOf(fd),
      // corporate bouquets (Nikita 15.12.2026): "id:flowers" of one bouquet, how many, the agreed price of one
      ...(fd.get("kind") === "bouquets" && {
        lines: [],
        bouquet: {
          count: int(fd, "bouquets"),
          price: int(fd, "bouquetPrice"),
          lines: parseLines(str(fd, "bouquetLines", 2000)).map((l) => ({ productId: l.productId, stems: l.qtyPacks })),
        },
      }),
    },
    actorOf(user),
  );
  if (!r.ok) return { error: r.error };
  redirect(`/quote?order=${r.id}`); // the confirmation by fact is written from the saved order (К31)
});

export const pctAction = logged("Процент предоплаты", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "id");
  return id ? reply(await o.setPrepaymentPct(id, int(fd, "pct"), actor), "Процент предоплаты изменён, цена пересчитана") : noOrder;
});

// «Отправить ещё раз»: the confirmation letter to the client's e-mail (review 09.11.2026, К23)
export const mailAction = logged("Письмо клиенту", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "id");
  if (!id) return noOrder;
  const r = await sendConfirmation(id, actor);
  return reply(r, r.ok ? `Письмо отправлено на ${r.to}` : "");
});

// One order-id action: confirm, resume, ready
export const statusAction = logged("Статус заказа", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "id");
  if (!id) return noOrder;
  const op = oneOf(fd, "op", ["confirm", "resume", "ready"], "confirm");
  const fn = { confirm: o.confirmOrder, resume: o.resumeOrder, ready: o.markReady }[op];
  return reply(
    await fn(id, actor),
    { confirm: "Заказ подтверждён и перемещён в «Бронь»", resume: "Бронь возобновлена, заказ перемещён в «Бронь»", ready: "Заказ перемещён в «На выдаче»" }[op],
  );
});

export const cancelAction = logged("Отмена заказа", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "id");
  return id ? reply(await o.cancelOrder(id, str(fd, "reason", 300), actor), `Заказ отменён: ${CLOSED}`) : noOrder;
});

// datetime-local comes without a zone; Kazakhstan is UTC+5 all year
export const extendHoldAction = logged("Продление брони", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "id");
  const v = str(fd, "until", 20);
  if (!id) return noOrder;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return { error: "Укажите новый срок" };
  return reply(await o.extendHold(id, new Date(`${v}:00+05:00`), actor), "Бронь продлена");
});

export const paymentAction = logged("Оплата или счёт", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "id");
  if (!id) return noOrder;
  const paid = fd.get("pending") !== "on";
  const before = await o.orderStatus(id);
  const r = await o.recordPayment(
    id,
    {
      amount: int(fd, "amount"),
      method: oneOf(fd, "method", METHODS, "kaspi_invoice"),
      paid,
      invoiceRef: str(fd, "invoiceRef", 100),
      note: str(fd, "note", 300),
      paidAt: paidAtOf(fd),
      receipt: paid ? await receiptOf(fd) : null,
      invoiceId: uuid(fd, "invoiceId") || undefined,
    },
    actor,
  );
  if (!paid) return reply(r, r.ok && r.invoiced ? "Счёт записан: ждём оплату, клиенту ушло сообщение в WhatsApp" : "Счёт записан, ожидается оплата");
  return reply(r, `Оплата записана${r.ok ? movedIf(before, await o.orderStatus(id)) : ""}`);
});

export const invoiceAction = logged("Счёт Kaspi: оплачен или отменён", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "paymentId");
  if (!id) return { error: "Счёт не найден" };
  if (fd.get("op") === "cancel") return reply(await o.cancelInvoice(id, actor), "Счёт отменён");
  const orderId = await o.orderOfPayment(id);
  const before = orderId && (await o.orderStatus(orderId));
  const r = await o.markInvoicePaid(id, actor, { paidAt: paidAtOf(fd), receipt: await receiptOf(fd) });
  return reply(r, `Счёт оплачен${r.ok && orderId ? movedIf(before || undefined, await o.orderStatus(orderId)) : ""}`);
});

export const receiptAction = logged("Чек к оплате", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "paymentId");
  const receipt = await receiptOf(fd);
  if (!id) return { error: "Платёж не найден" };
  if (!receipt) return { error: "Выберите файл чека" };
  return reply(await o.attachReceipt(id, receipt, actor), "Чек прикреплён");
});

// Full issue, or partial with packs:<itemId> fields (blank = 0) from the «Выдача» screen
export const issueAction = logged("Выдача", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "id");
  if (!id) return noOrder;
  const packs = fd.get("partial")
    ? Object.fromEntries([...fd.keys()].filter((k) => k.startsWith("packs:")).map((k) => [k.slice(6), str(fd, k) ? int(fd, k) : 0]))
    : undefined;
  return reply(await o.issueOrder(id, actor, packs), packs ? "Выдача записана" : "Заказ выдан и перемещён в «Выдан»");
});

export const noShowAction = logged("Не приехал за заказом", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "id");
  const d = day(fd, "day");
  if (!id || !d) return noOrder;
  // review 09.11.2026, К20: the client didn't come — cancelled, the flowers go back on sale, a paid prepayment stays as compensation
  return reply(await o.cancelOrder(id, `Не приехал за заказом ${dm(d)}`, actor), `Заказ отменён, цветы вернулись на склад: ${CLOSED}`);
});

export const discountAction = logged("Скидка на заказ", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "id");
  // a sum typed by hand wins over the 1/2/5/10 % chip
  const amount = str(fd, "custom") ? int(fd, "custom") : int(fd, "amount");
  return id ? reply(await o.setDiscount(id, amount, str(fd, "reason", 300), actor), "Скидка сохранена") : noOrder;
});

export const agreedPriceAction = logged("Договорная цена", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "id");
  return id ? reply(await o.setAgreedPrice(id, agreedOf(fd), actor), "Цена изменена, сумма пересчитана") : noOrder;
});

// Existing lines arrive as qty:<itemId>, additions as parallel addProduct / addPacks lists
export const editItemsAction = logged("Состав заказа", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "id");
  if (!id) return noOrder;
  const existing = [...fd.keys()]
    .filter((k) => k.startsWith("qty:"))
    .map((k) => ({ itemId: k.slice(4), qtyPacks: int(fd, k) }));
  const packs = fd.getAll("addPacks").map((v) => Number(String(v).trim() || 0));
  const added = fd
    .getAll("addProduct")
    .map((p, i) => ({ productId: String(p), qtyPacks: packs[i] }))
    .filter((a) => /^[0-9a-f-]{36}$/i.test(a.productId) && a.qtyPacks);
  if (added.some((a) => !Number.isInteger(a.qtyPacks) || a.qtyPacks < 0)) return { error: "Количество — целое число пачек" };
  return reply(await o.editItems(id, { existing, added }, actor), "Состав изменён");
});

export const substituteAction = logged("Замена в заказе", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const itemId = uuid(fd, "itemId");
  if (!itemId) return { error: "Строка не найдена" };
  return reply(await o.substituteItem(itemId, uuid(fd, "substituteId"), str(fd, "note", 300), actor), "Замена сохранена");
});

export const commentAction = logged("Комментарий к заказу", async (_: FormState, fd: FormData): Promise<FormState> => {
  await requireUser();
  const id = uuid(fd, "id");
  if (!id) return noOrder;
  await o.setComments(id, { commentInternal: str(fd, "comment", 2000), commentWaybill: str(fd, "commentWaybill", 500) });
  return (refresh(), { ok: "Сохранено" });
});

export const clientAction = logged("Карточка клиента", async (_: FormState, fd: FormData): Promise<FormState> => {
  await requireUser();
  const id = uuid(fd, "id");
  if (!id) return { error: "Клиент не найден" };
  const phone = str(fd, "phone", 30);
  const r = await updateClient(
    id,
    {
      phone: phone === str(fd, "phoneWas", 30) ? undefined : phone, // untouched: a page opened before a change elsewhere doesn't bring the old number back
      name: str(fd, "name", 100),
      company: str(fd, "company", 150),
      email: str(fd, "email", 200),
      clientType: oneOf(fd, "clientType", Object.keys(CLIENT_TYPES) as ClientType[], "flower_shop"),
      notes: str(fd, "notes", 2000),
    },
    fd.get("confirmed") === "1",
  );
  if (r.ok) return (refresh(), { ok: ["Сохранено", r.merged && "карточки объединены", r.was && `номер был ${prettyPhone(r.was)}, теперь ${prettyPhone(r.phone)}`].filter(Boolean).join(", ") });
  if (!("taken" in r)) return { error: r.error };
  const { phone: number, who, orders } = r.taken;
  return {
    confirm: `Номер ${prettyPhone(number)} уже есть в базе: ${who || "клиент без имени"}, заказов: ${orders}.\n\nОбъединить карточки? Заказы, переписка и заметки перейдут в эту карточку, вторая исчезнет. Разделить их обратно нельзя.`,
  };
});

// «Ссылка для заказа» in the Composer: the site form with this client's contacts filled in
export const prefillLinkAction = logged("Ссылка для заказа", async (phone: string) => {
  await requireUser();
  return createPrefill(phone);
});

export const sendAction = logged("Сообщение в WhatsApp", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const r = await sendMessage(
    { phone: str(fd, "phone", 30), text: str(fd, "text", 4000), templateKey: str(fd, "templateKey", 40), orderId: uuid(fd, "orderId") },
    actor,
  );
  if (!r.ok) return { error: r.error };
  refresh();
  return { ok: messaging().name === "fake" ? "Тестовый режим: Wazzup не подключён, сообщение только записано в журнал" : "Отправлено" };
});

// The assistant's draft in the client card: «Отправить» (as corrected in the field) or «Удалить» (spec §19)
export const draftAction = logged("Черновик бота", async (_: FormState, fd: FormData): Promise<FormState> => {
  const actor = actorOf(await requireUser());
  const id = uuid(fd, "id");
  if (!id) return { error: "Черновик не найден" };
  if (fd.get("op") === "delete") return reply(await deleteDraft(id), "Черновик удалён");
  const r = await sendDraft(id, str(fd, "text", 4000), actor);
  refresh(); // a failed send shows in the dialog as «не отправлено»
  if (!r.ok) return { error: r.error };
  return { ok: messaging().name === "fake" ? "Тестовый режим: Wazzup не подключён, сообщение только записано" : "Отправлено" };
});

// «Бот молчит / включить» for one chat
export const muteAction = logged("Бот в чате: молчит или отвечает", async (_: FormState, fd: FormData): Promise<FormState> => {
  await requireUser();
  const id = uuid(fd, "conversationId");
  if (!id) return { error: "Переписка не найдена" };
  const muted = fd.get("muted") === "1";
  await setAssistantMuted(id, muted);
  return (refresh(), { ok: muted ? "Бот молчит в этом чате" : "Бот снова отвечает в этом чате" });
});

// «Включить бота везде» on «Клиенты»: every chat the bot went quiet in, except those waiting for the manager
export const unmuteAllAction = logged("Бот во всех чатах: включить", async (): Promise<FormState> => {
  await requireUser();
  const n = await unmuteAll();
  return (refresh(), { ok: n ? `Бот снова отвечает в чатах: ${n}` : "Бот уже отвечает во всех чатах" });
});

// «Не актуально» on a card of «Новый» (Алиям 16.12.2026): the inquiry leaves the board, the client's next message brings it back
export const closeLeadAction = logged("Обращение: не актуально", async (_: FormState, fd: FormData): Promise<FormState> => {
  await requireUser();
  const id = uuid(fd, "conversationId");
  if (!id) return { error: "Переписка не найдена" };
  await closeLead(id);
  return (refresh(), { ok: "Убрано из «Новый». Напишет снова — вернётся" });
});
