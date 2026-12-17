"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

// Bottom bar of spec §5, with «Клиенты» out of «Настройки» (Nikita 24.10.2026). The home page "/" is the orders board, so «Сегодня» lives at /today.
// Six items, about 60 px each on a phone: a second line (sub) is small (review 09.11.2026, К2); «Склад» is the owner's
// seventh, out of «Настройки» (review 12.11.2026, К2), so her labels are a size smaller
const ITEMS: { href: string; label: string; sub?: string; owner?: boolean; d: string }[] = [
  { href: "/today", label: "Сегодня", d: "M8 3v3m8-3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z" },
  { href: "/quote", label: "Вручную", d: "M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm1 4h8M8 12h2m4 0h2m-8 4h2m4 0h2" },
  { href: "/orders", label: "Заказы", sub: "сайт + руч.", d: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" },
  { href: "/issue", label: "Выдача", d: "M3 7h11v9H3zM14 10h4l3 3v3h-7M7 19a2 2 0 1 0 0-.01M17 19a2 2 0 1 0 0-.01" },
  { href: "/clients", label: "Клиенты", d: "M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm13 9v-1a4 4 0 0 0-3-3.87M16 4.13a4 4 0 0 1 0 7.75" },
  { href: "/settings/products", label: "Склад", owner: true, d: "M21 8 12 3 3 8l9 5 9-5ZM3 8v8l9 5 9-5V8M12 13v8" },
  { href: "/more", label: "Настройки", d: "M3 6h11m4 0h3M3 12h3m4 0h11M3 18h13m4 0h1M16 4v4M8 10v4M18 16v4" },
];

export function Nav({ owner }: { owner: boolean }) {
  const path = usePathname();
  const items = ITEMS.filter((it) => owner || !it.owner);
  // the red count over «Сегодня» (Алиям 17.12.2026): read on every page change and once a minute
  const [count, setCount] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch("/today/count", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { n: number } | null) => live && j && setCount(j.n))
        .catch(() => {}); // offline for a moment: the last count stays
    void load();
    const t = setInterval(load, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [path]);
  return (
    <nav className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-white pb-[env(safe-area-inset-bottom)]">
      <ul className="mx-auto flex max-w-3xl">
        {items.map((it) => {
          const active = path.startsWith(it.href);
          return (
            <li key={it.href} className="flex-1">
              <Link
                href={it.href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-14 flex-col items-center justify-center gap-0.5 leading-tight font-medium ${items.length > 6 ? "text-[10px]" : "text-[11px]"} ${active ? "text-accent" : "text-muted"}`}
              >
                <span className="relative">
                  <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d={it.d} />
                  </svg>
                  {it.href === "/today" && count > 0 && (
                    <span className="absolute -top-1.5 left-4 min-w-5 rounded-full bg-up px-1 text-center text-[11px] leading-5 font-bold text-white tabular-nums">
                      {count > 99 ? "99+" : count}
                      <span className="sr-only"> новых</span>
                    </span>
                  )}
                </span>
                {it.label}
                {it.sub && <span className="-mt-0.5 text-[9px] leading-none font-normal">{it.sub}</span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
