"use client";

// Lets a hand-made menu or bar animate out before it disappears (Radix parts do this by themselves).
//
//   const menu = usePresence(open);
//   {menu.mounted ? <div className="pb-menu" data-state={menu.state}>…</div> : null}

import { useEffect, useState } from "react";

/** Exit animations in motion.css last at most this long. */
const EXIT_MS = 200;

export function usePresence(open: boolean, exitMs = EXIT_MS): { mounted: boolean; state: "open" | "closed" } {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    // Less motion asked for: no exit animation runs, so remove it at once
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setMounted(false);
      return;
    }
    const timer = setTimeout(() => setMounted(false), exitMs);
    return () => clearTimeout(timer);
  }, [open, exitMs]);
  return { mounted: open || mounted, state: open ? "open" : "closed" };
}
