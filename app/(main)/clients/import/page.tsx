import type { Metadata } from "next";
import { ActionForm, Submit } from "@/components/ActionForm";
import { BackLink, Field } from "@/components/ui";
import { requireOwner } from "@/lib/auth";
import { CLIENT_TYPES, IMPORT_FIELDS } from "@/services/clients";
import { importClientsAction } from "../actions";

export const metadata: Metadata = { title: "Импорт клиентов" };

const f = IMPORT_FIELDS;
const ABOUT: [string, string, string][] = [
  [f.phone.head, f.phone.also, "Обязательно. +7 777 123 45 67, 87771234567 или 77771234567; номер другой страны — с «+» и кодом. Если колонка пустая, номер ищется в других колонках"],
  [f.name.head, f.name.also, ""],
  [f.company.head, f.company.also, ""],
  [f.clientType.head, f.clientType.also, `Одно из: ${Object.values(CLIENT_TYPES).join(", ")}. Пусто или другое значение — «Новый»`],
  [f.email.head, f.email.also, "Неверный адрес не возьмётся"],
  [f.notes.head, f.notes.also, ""],
];

export default async function ImportClientsPage() {
  await requireOwner();
  return (
    <div className="space-y-4">
      <BackLink href="/clients">Клиенты</BackLink>
      <h1>Импорт клиентов</h1>
      <div className="card space-y-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-semibold">Какие колонки берёт импорт</p>
          <a href="/clients/import/template" className="btn px-3" download>
            Скачать шаблон .xlsx
          </a>
        </div>
        <ul className="space-y-2">
          {ABOUT.map(([head, also, note]) => (
            <li key={head}>
              <b>{head}</b> <span className="text-muted">— или «{also.split(", ").join("», «")}»</span>
              {note && <div className="text-muted">{note}</div>}
            </li>
          ))}
        </ul>
        <p className="text-muted">
          Первая строка — заголовки, порядок колонок любой. Колонки с другими заголовками (№, ИИН, адрес…) не берутся. Строки без телефона
          пропускаются. Если клиент с таким номером уже есть, у него заполнятся только пустые поля, а тип — если сейчас «Новый». Без строки
          заголовков: телефон в любой колонке, следом имя и магазин.
        </p>
      </div>
      <ActionForm action={importClientsAction} className="card space-y-3">
        <Field label="Файл .xlsx, .csv или .txt">
          <input name="file" type="file" accept=".xlsx,.csv,.txt,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="input py-2 text-sm" />
        </Field>
        <Field label="Или вставьте строки из Excel / Google-таблицы вместе со строкой заголовков">
          <textarea name="text" rows={8} className="input font-mono text-sm" placeholder={"Телефон\tИмя\tМагазин / компания\n+7 777 123 45 67\tАйгуль\tЦветы на Абая"} />
        </Field>
        <Submit className="btn-primary w-full">Загрузить</Submit>
      </ActionForm>
    </div>
  );
}
