// The names in a product's «Сорта внутри», as typed on the Склад: "Cadenza, Monte Carlo" → ["Cadenza", "Monte Carlo"]
export const varietyNames = (text: string | null) =>
  (text ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

// A variety's name as a folder and an address: "Mrs. Medvedeva" → "mrs-medvedeva", «Белая ночь» → "belaya-noch".
// The site makes the same slug from the same name (site/content/varieties.ts slugOf): change the two together
const RU = "абвгдежзиклмнопрстуфхцчшщъыьэюя";
const LAT = ["a", "b", "v", "g", "d", "e", "zh", "z", "i", "k", "l", "m", "n", "o", "p", "r", "s", "t", "u", "f", "h", "c", "ch", "sh", "sch", "", "y", "", "e", "yu", "ya"];
export const slugOf = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD") // é → e, й → и, ё → е
    .replace(/[̀-ͯ]/g, "")
    .replace(/[а-я]/g, (c) => LAT[RU.indexOf(c)] ?? "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
