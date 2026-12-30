// Unsaved work across the dashboard: a page says it has some, and the sidebar asks before leaving.
// Closing or reloading the tab asks too (the browser's own "Leave site?" question).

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
export function okToLeave(): boolean {
  return !hasUnsaved() || window.confirm("You have unsaved changes on this page. Leave without saving?");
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
