// Display formats of spec §15: "12 500 ₸", "06.03", "14:30", all in Asia/Almaty
const TZ = "Asia/Almaty";

// ru-RU groups digits with a no-break space; the ₸ sign is glued with one too
export const num = (n: number) => new Intl.NumberFormat("ru-RU").format(n);
export const tenge = (n: number) => `${num(n)} ₸`;
// «09 Strong Love»: a variety by its catalog number everywhere (management 15.12.2026); no number, just the name
export const numbered = (name: string, n: number | null | undefined) => (n ? `${String(n).padStart(2, "0")} ${name}` : name);

// Calendar day in Almaty as YYYY-MM-DD, so price periods switch at local midnight
export const almatyDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);

// "2027-03-06" → "06.03"
export const dm = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}`;

export const hm = (d: Date) =>
  new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: TZ }).format(d);

// "23.10 18:00"
export const dmhm = (d: Date) => `${dm(almatyDay(d))} ${hm(d)}`;

// With the year, for texts to clients: a season spans two years, and «05.03» written in October is ambiguous
// "2027-03-05" → "05.03.2027"
export const dmy = (day: string) => `${dm(day)}.${day.slice(0, 4)}`;
// "23.10.2026 18:00"
export const dmyhm = (d: Date) => `${dmy(almatyDay(d))} ${hm(d)}`;

// Postgres time "14:30:00" → "14:30"
export const hhmm = (t: string | null) => (t ? t.slice(0, 5) : "");

export const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// E.164 or null. +7 / 8 / 7 followed by 10 digits → "+77771006667"; another country's number (Nikita 30.12.2026) only with its
// «+»: without it a БИН or ИИН in an imported table would be a phone. «+87…» is a mistyped «87…», no country has it
export function normalizePhone(s: string): string | null {
  const t = s.replace(/[\s()-]/g, "");
  const m = /^(?:\+?7|8)(\d{10})$/.exec(t);
  return m ? `+7${m[1]}` : /^\+(?!87)[1-689]\d{9,14}$/.test(t) ? t : null; // shortcut: 10–15 digits, each country's own length isn't checked
}
export const PHONE_RULE = "+7 и 10 цифр, номер другой страны — с «+» и кодом, например +996 555 123 456";
export const PHONE_ERROR = `Телефон: ${PHONE_RULE}`;

// The number a Kaspi invoice goes to: +7 only
export function kaspiPhone(s: string) {
  const p = normalizePhone(s);
  return p?.startsWith("+7") ? p : null;
}

// " Aigul@Mail.KZ " → "aigul@mail.kz"; "" → null (no address); undefined when it isn't an address
export function normalizeEmail(s: string): string | null | undefined {
  const e = s.trim().toLowerCase();
  if (!e) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : undefined;
}

// "+77771006667" → "+7 777 100 66 67"
export const prettyPhone = (p: string) => p.replace(/^\+7(\d{3})(\d{3})(\d{2})(\d{2})$/, "+7 $1 $2 $3 $4");
