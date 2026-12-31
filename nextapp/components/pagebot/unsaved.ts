// Unsaved work across the dashboard: a page says it has some, and the sidebar asks before leaving.
// Closing or reloading the tab asks too (the browser's own "Leave site?" question).

import { askConfirm } from "./ui/dialogs";
import { tNow } from "./i18n";

const pending = new Set<string>();

/** Marks (or clears) unsaved work under a name, e.g. "shop-settings" or "product-draft". */
export function setUnsaved(name: string, unsaved: boolean): void {
  if (unsaved) pending.add(name);
  else pending.delete(name);
}

export function hasUnsaved(): boolean {
  return pending.size > 0;
}

/** True when it's fine to leave the page: nothing unsaved, or the owner said yes. */
export async function okToLeave(): Promise<boolean> {
  if (!hasUnsaved()) return true;
  return askConfirm({
    title: tNow("Leave without saving?"),
    body: tNow("You have unsaved changes on this page. They will be lost."),
    confirmLabel: tNow("Leave"),
    cancelLabel: tNow("Stay"),
    danger: true,
  });
}

let listening = false;
/** Turns on the browser's "Leave site?" question for unsaved work. Safe to call more than once. */
export function warnOnTabClose(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("beforeunload", (e) => {
    if (hasUnsaved() && !skipTabCloseWarning) e.preventDefault();
  });
}

let skipTabCloseWarning = false;
/** For leaving on purpose (going to Facebook's login after saving). */
export function leaveWithoutWarning(): void {
  skipTabCloseWarning = true;
}
