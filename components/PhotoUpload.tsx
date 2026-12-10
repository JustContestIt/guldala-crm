"use client";

import { useState, useTransition } from "react";
import type { FormState } from "@/lib/form";

// A phone photo is 3–12 MB. The browser turns it upright, fits it into 1600 px and re-encodes it to JPEG under 0.9 MB:
// a server action's 1 MB is enough, the 1 GB server never decodes an image, and the camera's GPS tags stay on the phone
async function shrink(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file); // throws on what this browser can't read (a HEIC on a PC)
  for (const [side, quality] of [[1600, 0.85], [1600, 0.7], [1200, 0.7]] as const) {
    const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff"; // a PNG's transparent background would turn black in a JPEG
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((done) => c.toBlob(done, "image/jpeg", quality));
    if (blob && blob.size <= 900_000) return blob;
  }
  throw new Error("still over the limit");
}

// «+ Фото» of one variety on the «Склад»: each chosen photo goes in its own request; left: how many more the variety takes
export function PhotoUpload({ action, variety, left }: { action: (prev: FormState, fd: FormData) => Promise<FormState>; variety: string; left: number }) {
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  return (
    <>
      <label className={`btn min-h-20 w-20 cursor-pointer text-center text-xs ${pending ? "pointer-events-none opacity-60" : ""}`}>
        {pending ? "Загружаем…" : "+ Фото"}
        <input
          type="file"
          accept="image/*"
          multiple
          disabled={pending}
          className="sr-only"
          aria-label={`Добавить фото сорта ${variety}`}
          onChange={(e) => {
            const input = e.currentTarget;
            const files = [...(input.files ?? [])];
            start(async () => {
              let failed = files.length > left ? `Больше ${left} фото этому сорту не добавить` : "";
              for (const f of files.slice(0, left)) {
                try {
                  const fd = new FormData();
                  fd.set("variety", variety);
                  fd.set("photo", await shrink(f), "photo.jpg");
                  failed = (await action(null, fd))?.error ?? failed;
                } catch {
                  failed = `Не удалось загрузить «${f.name}». Сохраните фото как JPEG и попробуйте ещё раз`;
                }
              }
              input.value = ""; // the same file can be chosen again
              setError(failed);
            });
          }}
        />
      </label>
      {error && (
        <p role="alert" className="w-full rounded-lg bg-up-bg px-3 py-2 text-sm text-up">
          {error}
        </p>
      )}
    </>
  );
}
