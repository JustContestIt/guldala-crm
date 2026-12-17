"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { cancelAction, issueAction, statusAction } from "@/app/(main)/actions";
import type { FormState } from "@/lib/form";
import { canMove } from "@/lib/status";
import { toast } from "./Toaster";
import type { Status } from "@/lib/calc";

// Spec §5.4: drag a card to another status — the phone first. Touch: hold ~0.3 s, then drag (a quick swipe still
// scrolls the strip, a tap still opens the order). Mouse: drag right away. A drop does what the card's button does,
// through the same server actions. Markup contract: columns [data-col], cards [data-card] with data-status,
// data-number, data-due, data-balance, data-invoice, data-invoice-amount, data-invoice-method.
const HOLD_MS = 300;
const SLOP = 8; // px a finger may wander while holding before it counts as a scroll

type Drag = { el: HTMLElement; id: string; status: Status; ghost: HTMLElement; dx: number; dy: number; x: number; y: number; over: HTMLElement | null };

export function DragBoard({ ready, children }: { ready: boolean; children: ReactNode }) {
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = box.current!;
    let drag: Drag | null = null;
    let pending: { el: HTMLElement; x: number; y: number; timer?: number; mouse: boolean } | null = null;
    let swallowClick = false;
    let raf = 0;

    const cols = () => [...root.querySelectorAll<HTMLElement>("[data-col]")];
    const wide = () => root.querySelector<HTMLElement>("[data-wide]");
    // the card's payment window (components/PayForm): a drop on «Предоплачен» / «Полностью оплачен» opens it
    const payButton = (el: HTMLElement) => el.querySelector<HTMLButtonElement>("[data-pay] > button");
    // expired is the system's move only; ready only when the season uses it, and only paid in full (Алиям 17.12.2026);
    // «Полностью оплачен» is a column, not a status: the balance paid through the window
    const allowed = (el: HTMLElement, from: Status, to: string) => {
      const owes = Number(el.dataset.balance) > 0;
      if (to === "paid") return (from === "confirmed" || from === "prepaid") && owes && !!payButton(el);
      if (to === "ready" && (!ready || owes)) return false;
      return to !== from && to !== "expired" && canMove(from, to as Status);
    };

    const start = (el: HTMLElement, x: number, y: number) => {
      const r = el.getBoundingClientRect();
      const ghost = el.cloneNode(true) as HTMLElement;
      Object.assign(ghost.style, {
        position: "fixed", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, margin: "0", zIndex: "60",
        pointerEvents: "none", transform: "rotate(2deg) scale(1.03)", boxShadow: "0 12px 32px rgb(0 0 0 / 0.18)", opacity: "0.96",
      });
      document.body.appendChild(ghost);
      el.style.opacity = "0.35";
      const status = el.dataset.status as Status;
      drag = { el, id: el.dataset.card!, status, ghost, dx: x - r.left, dy: y - r.top, x, y, over: null };
      for (const c of cols()) if (allowed(el, status, c.dataset.col ?? "")) c.dataset.drop = "";
      document.body.style.userSelect = "none";
      navigator.vibrate?.(15);
      raf = requestAnimationFrame(tick);
    };

    // follow the finger; scroll the page when the finger nears the top or the bottom bar, the board near a side
    const tick = () => {
      if (!drag) return;
      const edge = 90;
      const still = drag.over?.dataset.col === "cancelled"; // the cancel zone is fixed: don't scroll the page away under it
      if (!still && drag.y < edge) window.scrollBy(0, -12);
      else if (!still && drag.y > window.innerHeight - edge - 56) window.scrollBy(0, 12);
      if (drag.x < edge) wide()?.scrollBy(-16, 0);
      else if (drag.x > window.innerWidth - edge) wide()?.scrollBy(16, 0);
      move(drag.x, drag.y);
      raf = requestAnimationFrame(tick);
    };

    const move = (x: number, y: number) => {
      if (!drag) return;
      drag.x = x;
      drag.y = y;
      drag.ghost.style.left = `${x - drag.dx}px`;
      drag.ghost.style.top = `${y - drag.dy}px`;
      const over = (document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-col]") ?? null) as HTMLElement | null;
      const target = over && "drop" in over.dataset ? over : null;
      if (target !== drag.over) {
        if (drag.over) delete drag.over.dataset.over;
        if (target) target.dataset.over = "";
        drag.over = target;
      }
    };

    const finish = (drop: boolean) => {
      cancelAnimationFrame(raf);
      if (pending?.timer) clearTimeout(pending.timer);
      pending = null;
      if (!drag) return;
      const d = drag;
      drag = null;
      d.ghost.remove();
      d.el.style.opacity = "";
      document.body.style.userSelect = "";
      for (const c of cols()) {
        delete c.dataset.drop;
        delete c.dataset.over;
      }
      swallowClick = true; // the click that ends a drag must not open the order
      setTimeout(() => (swallowClick = false), 400);
      if (drop && d.over) void act(d.el, d.id, d.status, d.over.dataset.col ?? "");
    };

    const run = async (action: (s: FormState, fd: FormData) => Promise<FormState>, fields: Record<string, string>) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.set(k, v);
      const r = await action(null, fd);
      if (r?.error) alert(r.error); // nothing moved: the card stays where it was
      else if (r?.ok) toast(r.ok);
      router.refresh();
    };

    // the drop = the button of that transition (same actions, same checks, same journal)
    const act = async (el: HTMLElement, id: string, from: Status, to: string) => {
      const n = el.dataset.number ?? "";
      if (to === "confirmed") return run(statusAction, { id, op: from === "expired" ? "resume" : "confirm" });
      if (to === "ready") return run(statusAction, { id, op: "ready" });
      if (to === "prepaid" || to === "paid") {
        // the payment window: sum, method, time, receipt (Алиям 17.12.2026); onto «Полностью оплачен» it asks the whole balance
        const b = payButton(el);
        if (!b) return router.push(`/orders/${id}`);
        swallowClick = false; // this click is ours; the browser's own click after the drop still gets swallowed
        b.click();
        swallowClick = true;
        const sum = b.parentElement?.querySelector<HTMLInputElement>("dialog input[name=amount]");
        if (sum && to === "paid") sum.value = el.dataset.balance ?? sum.value;
        return;
      }
      if (to === "issued") {
        if (Number(el.dataset.balance) > 0) return router.push(`/orders/${id}`); // cash or Kaspi for the balance — chosen there
        return confirm(`Выдать ${n} целиком?`) && run(issueAction, { id });
      }
      if (to === "cancelled") {
        const reason = prompt(`${n}: причина отмены`)?.trim();
        return reason ? run(cancelAction, { id, reason }) : undefined;
      }
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || drag) return;
      const t = e.target as HTMLElement;
      if (t.closest("button, input, select, textarea, label, dialog")) return; // the card's own buttons and its open payment window
      const el = t.closest<HTMLElement>("[data-card]");
      if (!el || !root.contains(el)) return;
      const mouse = e.pointerType === "mouse";
      pending = { el, x: e.clientX, y: e.clientY, mouse };
      if (!mouse) pending.timer = window.setTimeout(() => pending && start(pending.el, pending.x, pending.y), HOLD_MS);
    };

    const onMove = (e: PointerEvent) => {
      if (drag) return move(e.clientX, e.clientY);
      if (!pending) return;
      const far = Math.hypot(e.clientX - pending.x, e.clientY - pending.y) > (pending.mouse ? 5 : SLOP);
      if (!far) return;
      if (pending.mouse) start(pending.el, e.clientX, e.clientY);
      else finish(false); // the finger moved before the hold: it's a scroll
    };

    // while dragging the page must not scroll under the finger; non-passive so preventDefault works
    const onTouchMove = (e: TouchEvent) => {
      if (drag) e.preventDefault();
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onClick = (e: MouseEvent) => {
      if (swallowClick) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const noNative = (e: Event) => e.preventDefault(); // the browser's own link drag would cancel ours
    const onMenu = (e: Event) => {
      if (pending || drag) e.preventDefault(); // a long press on a link must not open the browser menu
    };

    root.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    root.addEventListener("click", onClick, true);
    root.addEventListener("contextmenu", onMenu);
    root.addEventListener("dragstart", noNative);
    return () => {
      finish(false);
      root.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("touchmove", onTouchMove);
      root.removeEventListener("click", onClick, true);
      root.removeEventListener("contextmenu", onMenu);
      root.removeEventListener("dragstart", noNative);
    };
  }, [ready, router]);

  // On a laptop the columns are wider than the screen and the board's own scrollbar is under the longest column, so a
  // mouse can't reach «Выдан» (Алиям 17.12.2026): a copy of that scrollbar stays at the bottom of the screen, above the nav
  // Scrolled down a long column, the columns' names stay over the top of the screen (Nikita 17.12.2026)
  const bar = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const board = box.current!.querySelector<HTMLElement>("[data-wide]");
    const b = bar.current!;
    const h = head.current!;
    if (!board) return;
    const wideScreen = matchMedia("(min-width: 64rem)"); // lg: columns side by side; the phone has a row per column
    const fit = () => {
      (b.firstElementChild as HTMLElement).style.width = `${board.scrollWidth}px`;
      b.hidden = board.scrollWidth <= board.clientWidth; // the phone's rows, or a screen wide enough for every column
    };
    const names = () => {
      const at = board.getBoundingClientRect();
      const inner = h.firstElementChild as HTMLElement;
      inner.style.width = `${board.scrollWidth}px`;
      inner.replaceChildren(
        ...[...board.querySelectorAll<HTMLElement>(":scope > section")].map((s) => {
          const r = s.getBoundingClientRect();
          const d = document.createElement("div");
          d.className = "absolute inset-y-1 flex items-center truncate rounded-xl border border-line bg-white px-3 text-sm font-semibold shadow-sm";
          d.style.left = `${r.left - at.left + board.scrollLeft}px`;
          d.style.width = `${r.width}px`;
          d.textContent = s.querySelector("h2")?.textContent ?? "";
          return d;
        }),
      );
      h.scrollLeft = board.scrollLeft;
    };
    const onPage = () => {
      const r = board.getBoundingClientRect();
      const show = wideScreen.matches && r.top < 0 && r.bottom > 160;
      if (show && h.hidden) names();
      h.hidden = !show;
    };
    const toBar = () => {
      if (b.scrollLeft !== board.scrollLeft) b.scrollLeft = board.scrollLeft;
      h.scrollLeft = board.scrollLeft;
    };
    const toBoard = () => {
      if (board.scrollLeft !== b.scrollLeft) board.scrollLeft = b.scrollLeft;
    };
    const ro = new ResizeObserver(() => {
      fit();
      if (!h.hidden) names(); // a card moved: the counts in the names changed
    });
    ro.observe(board);
    board.addEventListener("scroll", toBar, { passive: true });
    b.addEventListener("scroll", toBoard, { passive: true });
    window.addEventListener("scroll", onPage, { passive: true });
    return () => {
      ro.disconnect();
      board.removeEventListener("scroll", toBar);
      b.removeEventListener("scroll", toBoard);
      window.removeEventListener("scroll", onPage);
    };
  }, []);

  return (
    <div ref={box}>
      {/* no room of its own (-mb): it only shows once the board's own headers are above the screen */}
      <div ref={head} hidden aria-hidden="true" className="pointer-events-none sticky top-0 z-20 -mb-11 h-11 overflow-hidden bg-surface/90 backdrop-blur-sm">
        <div className="relative h-full" />
      </div>
      {children}
      <div
        ref={bar}
        hidden
        aria-hidden="true"
        className="bar-scrollbar sticky bottom-[calc(3.5rem+1px+env(safe-area-inset-bottom))] z-10 overflow-x-auto border-t border-line bg-surface"
      >
        <div className="h-px" />
      </div>
    </div>
  );
}
