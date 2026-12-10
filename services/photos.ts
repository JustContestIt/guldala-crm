// Photos of varieties for the site, uploaded on the «Склад» (Nikita 10.12.2026): JPEG files on disk, a folder per variety.
// No table: the folders are the list, a file's name starts with its upload time, so the first photo is the oldest one.
import { mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { slugOf } from "@/lib/slug";

// production: a volume (Dockerfile, deploy/docker-compose.yml); otherwise ./uploads, out of git
const root = () => path.join(process.env.UPLOADS_DIR ?? path.join(process.cwd(), "uploads"), "varieties");
const SLUG = /^[a-z0-9-]{1,60}$/;
const FILE = /^[0-9a-z]{1,30}\.jpg$/;
export const MAX_PHOTOS = 8; // per variety: the site's gallery shows them all as thumbnails
// the browser sends up to 0.9 MB (components/PhotoUpload.tsx) and a server action takes 1 MB at most
const MAX_BYTES = 1_000_000;

type Res = { ok: true } | { ok: false; error: string };
const no = (error: string): Res => ({ ok: false, error });
const filesIn = async (dir: string) => (await readdir(dir).catch(() => [])).filter((f) => FILE.test(f)).sort();

// slug → its files, the card's photo first
export async function listPhotos(): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const slug of await readdir(root()).catch(() => [])) {
    const files = SLUG.test(slug) ? await filesIn(path.join(root(), slug)) : [];
    if (files.length) out[slug] = files;
  }
  return out;
}

export async function addPhoto(variety: string, bytes: Uint8Array): Promise<Res> {
  const slug = slugOf(variety);
  if (!slug) return no("Сорт не найден");
  // our form re-encodes every photo to JPEG in the browser; the file is later served as image/jpeg whatever it holds
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return no("Нужно фото в формате JPEG");
  if (bytes.length > MAX_BYTES) return no("Фото слишком большое");
  const dir = path.join(root(), slug);
  await mkdir(dir, { recursive: true });
  if ((await filesIn(dir)).length >= MAX_PHOTOS) return no(`У сорта уже ${MAX_PHOTOS} фото — удалите лишнее`);
  // 8 characters of time (until 2059), then 4 random ones: two photos of one millisecond don't collide
  const name = Date.now().toString(36) + Math.random().toString(36).slice(2, 6).padEnd(4, "0");
  await writeFile(path.join(dir, `${name}.jpg`), bytes);
  return { ok: true };
}

export async function deletePhoto(slug: string, file: string): Promise<Res> {
  if (!SLUG.test(slug) || !FILE.test(file)) return no("Фото не найдено");
  await unlink(path.join(root(), slug, file)).catch(() => {}); // already gone is fine
  return { ok: true };
}

// The bytes for GET /media/<slug>/<file>; null when there is no such photo
export async function readPhoto(slug: string, file: string) {
  if (!SLUG.test(slug) || !FILE.test(file)) return null;
  return readFile(path.join(root(), slug, file)).catch(() => null);
}
