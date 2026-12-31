"use client";

// Short messages that confirm an action ("Saved", "Order #12 marked shipped") and go away by themselves.
// Errors stay on the page instead (next to what failed), because the owner has to act on them.

import { useEffect, useState } from "react";

type Toast = { id: number; text: string; kind: "ok" | "error"; leaving?: boolean };
let push: ((toast: Toast) => void) | null = null;
let nextId = 1;

/** Shows a short message at the bottom of the screen for a few seconds. */
export function toast(text: string, kind: Toast["kind"] = "ok"): void {
  push?.({ id: nextId++, text, kind });
}

const SHOW_MS = 4000;
/** How long it fades before it is removed (motion.css .pb-toast[data-leaving]). */
const LEAVE_MS = 200;

/** Put once in the PageBot layout. */
export function ToastHost() {
  const [toasts, setToasts] = useState<Toast[]>([]);

  useEffect(() => {
    push = (t) => {
      setToasts((list) => [...list.slice(-2), t]);
      setTimeout(() => setToasts((list) => list.map((x) => (x.id === t.id ? { ...x, leaving: true } : x))), SHOW_MS - LEAVE_MS);
      setTimeout(() => setToasts((list) => list.filter((x) => x.id !== t.id)), SHOW_MS);
    };
    return () => {
      push = null;
    };
  }, []);

  return (
    // Above the phone tab bar; screen readers read each new message out
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-20 z-[70] flex flex-col items-center gap-2 px-4 md:bottom-6"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          data-leaving={t.leaving ? "" : undefined}
          className={`pb-toast pointer-events-auto max-w-md rounded-xl px-4 py-3 text-base shadow-lg ${
            t.kind === "ok" ? "bg-gray-900 text-white" : "bg-red-700 text-white"
          }`}
        >
          {t.kind === "ok" ? "✓ " : "⚠️ "}
          {t.text}
        </div>
      ))}
    </div>
  );
}
