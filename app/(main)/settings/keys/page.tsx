import type { Metadata } from "next";
import { ActionForm, Submit } from "@/components/ActionForm";
import { BackLink, Field } from "@/components/ui";
import { requireOwner } from "@/lib/auth";
import { keyInfo } from "@/services/keys";
import { keysAction } from "../actions";

export const metadata: Metadata = { title: "Ключи" };

const state = (tail: string | null) => (tail ? `задан, …${tail}` : "не задан");

// «Настройки → Ключи» (12.12.2026): the Wazzup, OpenAI and Telegram keys; a saved key is never shown back, only its last four characters.
// new-password keeps the browser from filling in the CRM login password.
export default async function KeysPage() {
  await requireOwner();
  const k = keyInfo();
  return (
    <div className="space-y-4">
      <BackLink href="/more">Настройки</BackLink>
      <h1>Ключи</h1>
      <ActionForm action={keysAction} className="card space-y-3">
        <Field label={`Wazzup — ${state(k.wazzup)}`}>
          <input name="wazzup" type="password" className="input" autoComplete="new-password" spellCheck={false} placeholder="Новый ключ API из кабинета Wazzup" />
        </Field>
        <Field label={`OpenAI — ${state(k.openai)}`}>
          <input name="openai" type="password" className="input" autoComplete="new-password" spellCheck={false} placeholder="Новый ключ с platform.openai.com" />
        </Field>
        <Field label={`Telegram для уведомлений — ${state(k.telegram)}${k.telegram && !k.telegramChat ? ", чат ещё не найден" : ""}`}>
          <input name="telegram" type="password" className="input" autoComplete="new-password" spellCheck={false} placeholder="Токен бота из @BotFather" />
        </Field>
        <p className="text-sm text-muted">
          Telegram: создайте бота в @BotFather, вставьте сюда его токен и напишите боту /start (или добавьте его в группу менеджеров) — туда придут уведомления о
          новых заказах и о чатах, которые бот передал менеджеру.
        </p>
        <p className="text-sm text-muted">
          Пустое поле — ключ остаётся прежним. Перед сохранением CRM проверяет ключ: у Wazzup — канал WhatsApp (и сразу подписывает вебхуки), у OpenAI — что ключ принят. Баланс
          OpenAI здесь не виден: platform.openai.com → Billing.
        </p>
        <Submit>Проверить и сохранить</Submit>
      </ActionForm>
    </div>
  );
}
