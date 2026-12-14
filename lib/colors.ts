// The site's colors (site/content/colors.ts): the site and the bot show a product only in one of them
// cream is its own line and lilac, violet and purple are one «пурпурный» (the client's list of 09.12.2026)
export const COLORS = { red: "красный", white: "белый", cream: "сливочный", pink: "розовый", yellow: "жёлтый", purple: "пурпурный", orange: "оранжевый" } as const;
export type Color = keyof typeof COLORS;
// «Красные классические»: how the Склад, «Сегодня» and «Вручную» group products, a variety each (Nikita 12.12.2026);
// «пионовидные», the site's word, not «махровые» (call 14.12.2026)
export const lineLabel = (color: string | null, type: string | null) => {
  const c = color && color in COLORS ? COLORS[color as Color].replace(/ый$/, "ые") : "без цвета";
  return `${c[0].toUpperCase()}${c.slice(1)} ${type === "double" ? "пионовидные" : "классические"}`;
};
