import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { slugOf, varietyNames } from "@/lib/slug";
import { addPhoto, deletePhoto, listPhotos, MAX_PHOTOS, readPhoto } from "./photos";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "guldala-photos-"));
  process.env.UPLOADS_DIR = dir;
});
afterAll(() => rm(dir, { recursive: true, force: true }));

it("names of «Сорта внутри» and their slugs, the same as the site's", () => {
  expect(varietyNames(" Polar Bear, ,Белая ночь ")).toEqual(["Polar Bear", "Белая ночь"]);
  expect(varietyNames(null)).toEqual([]);
  expect(["Mrs. Medvedeva", "Белая ночь", "Crème Fraîche", "Жёлтый", "!!!"].map(slugOf)).toEqual(["mrs-medvedeva", "belaya-noch", "creme-fraiche", "zheltyi", ""]);
});

it("keeps a variety's photos in upload order, serves and deletes them", async () => {
  expect(await listPhotos()).toEqual({});
  expect(await addPhoto("Royal Virgin", JPEG)).toEqual({ ok: true });
  expect(await addPhoto("royal  virgin", new Uint8Array([...JPEG, 9]))).toEqual({ ok: true }); // the same variety
  const { "royal-virgin": files, ...rest } = await listPhotos();
  expect(rest).toEqual({});
  expect(files).toHaveLength(2);
  expect([...(await readPhoto("royal-virgin", files[0]))!]).toEqual([...JPEG]); // the first uploaded is the first shown
  expect(await deletePhoto("royal-virgin", files[0])).toEqual({ ok: true });
  expect((await listPhotos())["royal-virgin"]).toEqual([files[1]]);
});

it("refuses what is not a small JPEG, a ninth photo and a path out of the folder", async () => {
  expect(await addPhoto("Royal Virgin", new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toMatchObject({ ok: false }); // a PNG
  expect(await addPhoto("Royal Virgin", new Uint8Array(1_000_001).fill(0xff).fill(0xd8, 1, 2))).toMatchObject({ ok: false });
  expect(await addPhoto("!!!", JPEG)).toMatchObject({ ok: false });
  for (let i = 0; i < MAX_PHOTOS; i++) await addPhoto("Full", JPEG);
  expect(await addPhoto("Full", JPEG)).toMatchObject({ ok: false });
  expect((await listPhotos()).full).toHaveLength(MAX_PHOTOS);

  await writeFile(path.join(dir, "secret.jpg"), JPEG);
  expect(await readPhoto("..", "secret.jpg")).toBeNull();
  expect(await readPhoto("full", "../../secret.jpg")).toBeNull();
  expect(await deletePhoto("..", "secret.jpg")).toMatchObject({ ok: false });
  expect(await readPhoto("full", "nope.jpg")).toBeNull();
});
