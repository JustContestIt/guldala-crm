"use client";

import { useEffect, useState } from "react";

// «Наверх» on the long orders board (Алиям 17.12.2026): bottom right above the nav bar, once the page is scrolled down
export function ScrollTop() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const on = () => setShown(window.scrollY > 600);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return (
    <button
      type="button"
      aria-label="Наверх"
      title="Наверх"
      tabIndex={shown ? 0 : -1}
      onClick={() => window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })}
      className={`fixed right-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-20 grid size-12 place-items-center rounded-full bg-accent text-white shadow-lg transition-[opacity,translate] duration-200 motion-reduce:transition-none ${
        shown ? "opacity-100" : "pointer-events-none translate-y-2 opacity-0"
      }`}
    >
      <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 19V5m-6 6 6-6 6 6" />
      </svg>
    </button>
  );
}
