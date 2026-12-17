// seasons.settings (spec §5.8, §6). Every [ДОПУЩЕНИЕ] of the spec lives here, so Tatiana's answer is one edit.
export type SeasonSettings = {
  pack_size: number;
  min_order_stems: number;
  min_order_scope: "total" | "per_color"; // open question 1
  hold_days: number;
  prepayment_min_pct: number;
  prepayment_max_pct: number;
  prepayment_step: number;
  pickup_hours: string; // "08:00–18:00"
  pickup_hours_peak: string;
  peak_hours_from: string; // YYYY-MM-DD, from this day pickup_hours_peak apply
  ready_status_enabled: boolean;
  issue_on_full_payment_allowed: boolean;
  price_lock_on: "prepaid" | "confirmed"; // confirmed = at the booking, for every % (Nikita 10.11.2026, К28)
  client_notifications: "manual" | "auto";
  stock_many_above_stems: number; // the site says «В наличии» above this many free stems, «Ограниченное количество» down to one pack (client 12.12.2026)
  storage_fee_per_day: number; // ₸ per order for each day in the fridge, from the order day to pickup (spec §9)
  full_prepay_discount_pct: number; // off the grid price for a 100 % prepayment… (review 12.11.2026, Ц2)
  full_prepay_min_days: number; // …made at least this many days before pickup
  negotiable_from_stems: number; // from this many flowers in an order the price is agreed by hand, 0 = never (Tatiana 27.11.2026)
  double_price_per_stem: number; // a double (peony-like) tulip costs this at any order size, 0 = by the grid like a classic (Алиям 09.12.2026)
  white_every_packs: number; // one pack of white per this many packs of the order, 0 = no limit (client 17.12.2026; was 10 % of the flowers, call 14.12.2026)
  balance_due_date: string; // YYYY-MM-DD: the rest after the prepayment is paid by this day, «до 15 февраля, не позже» (call 14.12.2026); "" = at pickup
};

export const DEFAULT_SETTINGS: SeasonSettings = {
  pack_size: 20, // was 30: stems broke on the road (the client's management, 10.12.2026)
  min_order_stems: 140, // 7 packs of 20, the smallest band of the grid (was «от 150 шт», Tatiana 27.11.2026; Nikita 10.12.2026)
  min_order_scope: "total",
  hold_days: 3,
  prepayment_min_pct: 20, // the client picks 20…100 % at checkout (client 17.12.2026)
  prepayment_max_pct: 100,
  prepayment_step: 10,
  pickup_hours: "08:00–18:00",
  pickup_hours_peak: "08:00–23:00",
  peak_hours_from: "",
  ready_status_enabled: true, // the «На выдачу» column (Nikita 09.11.2026)
  issue_on_full_payment_allowed: true,
  price_lock_on: "confirmed",
  client_notifications: "manual",
  stock_many_above_stems: 2000,
  storage_fee_per_day: 1000,
  full_prepay_discount_pct: 0, // off since 03.12.2026: «условие больше не действует» (Алиям, client sheet)
  full_prepay_min_days: 30,
  negotiable_from_stems: 50_000,
  double_price_per_stem: 0,
  white_every_packs: 7, // 7 packs = 140 flowers take 1 pack of white
  balance_due_date: "",
};

// The 100 % prepayment discount; a season saved before 12.11.2026 has no such keys, the defaults apply
export const prepayDiscountTerms = (s: SeasonSettings) => ({
  pct: s.full_prepay_discount_pct ?? DEFAULT_SETTINGS.full_prepay_discount_pct,
  days: s.full_prepay_min_days ?? DEFAULT_SETTINGS.full_prepay_min_days,
});

// A season saved before 27.11.2026 has no such key: the default applies
export const negotiableFrom = (s: SeasonSettings) => s.negotiable_from_stems ?? DEFAULT_SETTINGS.negotiable_from_stems;
// A season saved before 09.12.2026 has neither key: doubles by the grid, no limit on white
export const doublePrice = (s: SeasonSettings) => s.double_price_per_stem ?? 0;
// a season saved before 17.12.2026 has no such key: 1 white pack per 7; before 14.12.2026 no balance day either: the rest at pickup
export const whiteEvery = (s: SeasonSettings) => s.white_every_packs ?? DEFAULT_SETTINGS.white_every_packs;
export const balanceDue = (s: SeasonSettings) => s.balance_due_date || null;
// white packs over one per `every` packs of the whole order, whites counted in it (client 17.12.2026) → what to say, else null.
// Whites only together with other colours (Nikita 14.12.2026): a whites-only order is always over
export function whiteOver(lines: { color: string | null; qtyPacks: number }[], s: SeasonSettings) {
  const every = whiteEvery(s);
  const packs = (ls: typeof lines) => ls.reduce((a, l) => a + l.qtyPacks, 0);
  const white = packs(lines.filter((l) => l.color === "white"));
  const max = Math.floor(packs(lines) / every);
  return every > 0 && white > max
    ? `Белые — только вместе с другими цветами: 1 пачка белых на каждые ${every} пачек заказа. Сейчас белых ${white} пач. из ${packs(lines)}, можно ${max}.`
    : null;
}

// "08:00–18:00" → ["08:00", "18:00"]; null if it isn't a range
export function parseHours(s: string): [string, string] | null {
  const m = /^(\d{2}:\d{2})\s*[–-]\s*(\d{2}:\d{2})$/.exec(s.trim());
  return m && m[1] < m[2] ? [m[1], m[2]] : null;
}

export const hoursFor = (s: SeasonSettings, day: string | null) =>
  day && s.peak_hours_from && day >= s.peak_hours_from ? s.pickup_hours_peak : s.pickup_hours;

export const pctOptions = (s: SeasonSettings) => {
  const out: number[] = [0]; // 0 = «Без предоплаты», the manager's only (call 14.12.2026)
  for (let p = s.prepayment_min_pct; p <= s.prepayment_max_pct; p += s.prepayment_step) out.push(p);
  return out;
};

export const SEASON_STATUS = { planning: "Планирование", open: "Открыт", closed: "Закрыт" } as const;
