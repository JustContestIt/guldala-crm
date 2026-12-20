"use server";

import { after } from "next/server";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireOwner } from "@/lib/auth";
import { oneOf, str, type FormState } from "@/lib/form";
import { BROADCAST_OFF, runBroadcast, startBroadcast, stopBroadcast } from "@/services/broadcast";
import { readXlsx } from "@/lib/xlsx";
import { CLIENT_TYPES, createClient, deleteClient, importClients, textTable, type ClientType } from "@/services/clients";
import { logged } from "@/services/journal";

const IDS = /^[0-9a-f-]{36}$/i;

export const createClientAction = logged("Новый клиент", async (_: FormState, fd: FormData): Promise<FormState> => {
  await requireOwner();
  const r = await createClient({
    phone: str(fd, "phone", 30),
    name: str(fd, "name", 100),
    company: str(fd, "company", 150),
    clientType: oneOf(fd, "clientType", Object.keys(CLIENT_TYPES) as ClientType[], "flower_shop"),
    notes: str(fd, "notes", 2000),
  });
  if (r.ok) redirect(`/clients/${r.id}`);
  return { error: r.error };
});

export const deleteClientAction = logged("Удалить клиента", async (_: FormState, fd: FormData): Promise<FormState> => {
  await requireOwner();
  const id = str(fd, "id", 40);
  if (!IDS.test(id)) return { error: "Клиент не найден" };
  const r = await deleteClient(id);
  if (!r.ok) return { error: r.error };
  redirect("/clients");
});

// A pasted list and / or a file: .xlsx (the template or any sheet), .csv / .txt in UTF-8 or Excel's Windows-1251
export const importClientsAction = logged("Импорт клиентов", async (_: FormState, fd: FormData): Promise<FormState> => {
  await requireOwner();
  const table = textTable(str(fd, "text", 500_000));
  const file = fd.get("file");
  if (file instanceof File && file.size) {
    const buf = Buffer.from(await file.arrayBuffer());
    if (/\.xls$/i.test(file.name)) return { error: "Старый формат .xls: откройте файл в Excel и сохраните как «Книга Excel (.xlsx)»" };
    if (/\.xlsx$/i.test(file.name)) {
      try {
        table.push(...readXlsx(buf));
      } catch {
        return { error: "Не получилось прочитать файл .xlsx: сохраните его заново в Excel и загрузите ещё раз" };
      }
    } else {
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
      } catch {
        text = new TextDecoder("windows-1251").decode(buf); // «CSV (разделители — запятые)» from a Russian Excel
      }
      table.push(...textTable(text.slice(0, 500_000)));
    }
  }
  const r = await importClients(table);
  if (!r.ok) return { error: r.error };
  refresh();
  return { ok: `Добавлено ${r.added}, дополнено ${r.updated}, уже были ${r.same}${r.skipped ? `, строк без телефона ${r.skipped}` : ""}${r.columns ? `. ${r.columns}` : ""}` };
});

export const broadcastAction = logged("Рассылка", async (_: FormState, fd: FormData): Promise<FormState> => {
  await requireOwner();
  if (BROADCAST_OFF) return { error: "Рассылка отключена" };
  const ids = fd.getAll("ids").map(String).filter((x) => IDS.test(x));
  const r = await startBroadcast(str(fd, "text", 2000), ids);
  if (!r.ok) return { error: r.error };
  after(() => runBroadcast(r.key)); // goes on after the answer, one message at a time
  redirect("/clients/broadcast?started=1");
});

// «Остановить» drops what is still queued; «Продолжить» picks up a broadcast a restart cut off
export const broadcastControlAction = logged("Рассылка: остановить или продолжить", async (_: FormState, fd: FormData): Promise<FormState> => {
  await requireOwner();
  const key = str(fd, "key", 60);
  if (fd.get("op") === "resume") {
    if (BROADCAST_OFF) return { error: "Рассылка отключена" };
    after(() => runBroadcast(key));
    return (refresh(), { ok: "Рассылка продолжается" });
  }
  const r = await stopBroadcast(key);
  if (!r.ok) return { error: r.error };
  refresh();
  return { ok: `Остановлено, не отправлено: ${r.removed}` };
});
