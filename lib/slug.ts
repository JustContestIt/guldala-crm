// The names in a product's «Сорта внутри», as typed on the Склад: "Cadenza, Monte Carlo" → ["Cadenza", "Monte Carlo"]
export const varietyNames = (text: string | null) =>
  (text ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

