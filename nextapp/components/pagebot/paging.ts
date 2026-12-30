// "Load more" for the Inbox and Orders lists. The server sends one page at a time, newest first;
// `?before=<date>_<id>` of the last item shown gives the next page.

/** The `before` value that asks for the page after this item. */
export function cursorOf<T extends { _id: string }>(item: T, field: keyof T): string {
  return `${String(item[field])}_${item._id}`;
}

/**
 * Puts a freshly loaded page together with what is already on screen: newer data wins for items in both,
 * items only on screen stay (pages loaded with "Load more"), and the result is sorted by `field`.
 */
export function mergeById<T extends { _id: string }>(
  shown: T[],
  fresh: T[],
  field: keyof T,
  order: "newest-first" | "oldest-first"
): T[] {
  const byId = new Map(shown.map((item) => [item._id, item]));
  for (const item of fresh) byId.set(item._id, item);
  const sign = order === "newest-first" ? -1 : 1;
  return [...byId.values()].sort((a, b) => {
    const diff = new Date(String(a[field])).getTime() - new Date(String(b[field])).getTime();
    return diff !== 0 ? sign * diff : sign * a._id.localeCompare(b._id);
  });
}

/** Page sizes the server uses: a full page means there may be more. */
export const PAGE_SIZES = { conversations: 100, messages: 200, orders: 200 };
