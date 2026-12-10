import { readPhoto } from "@/services/photos";

// A variety's photo uploaded on the «Склад». Public like the site that shows it: proxy.ts lets /media/ through without a
// session. A name never repeats, so browsers and the site's image cache may keep the file for good
export async function GET(_: Request, { params }: { params: Promise<{ slug: string; file: string }> }) {
  const { slug, file } = await params;
  const bytes = await readPhoto(slug, file);
  if (!bytes) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(bytes), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
  });
}
