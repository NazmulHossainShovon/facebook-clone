"use client";

// Products: the list comes first (search, filters, stock at a glance), with quick changes right on each product:
// stock − / +, on sale on/off, the Messenger link. Adding and editing open a sheet over the list.

import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link2, Minus, MoreHorizontal, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import apiClient from "../../../lib/api-client";
import { useLive } from "components/pagebot/live/ShopLive";
import { Product, errorMessage, inputClass } from "components/pagebot/types";
import { askConfirm, showLink } from "components/pagebot/ui/dialogs";
import { tNow, useT } from "components/pagebot/i18n";
import { toast } from "components/pagebot/ui/toast";
import { Button, EmptyState, Notice, PageHeader, Skeleton } from "components/pagebot/ui/primitives";
import { warnOnTabClose } from "components/pagebot/unsaved";
import ProductEditor from "components/pagebot/products/ProductEditor";

/** Keep in step with the server's LOW_STOCK (Home's "Stock to refill"). */
const LOW_STOCK = 3;

type Filter = "all" | "low" | "out" | "off";
const FILTERS: { filter: Filter; label: string }[] = [
  { filter: "all", label: "All" },
  { filter: "low", label: "Running low" },
  { filter: "out", label: "Sold out" },
  { filter: "off", label: "Off sale" },
];

const matches = (p: Product, filter: Filter) =>
  filter === "all" ? true
  : filter === "off" ? !p.active
  : filter === "out" ? p.active && p.stock === 0
  : p.active && p.stock > 0 && p.stock <= LOW_STOCK;

function StockBadge({ p }: { p: Product }) {
  const t = useT();
  if (!p.active) return <span className="rounded-full bg-gray-200 px-2 py-0.5 text-xs font-medium text-gray-700">{t("Off sale")}</span>;
  if (p.stock === 0) return <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">{t("Sold out")}</span>;
  if (p.stock <= LOW_STOCK) return <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">{t("{n} left", { n: p.stock })}</span>;
  return <span className="rounded-full bg-green-50 px-2 py-0.5 text-xs font-medium text-green-800">{t("{n} in stock", { n: p.stock })}</span>;
}

/** On sale on/off, as a switch. */
function SaleSwitch({ on, disabled, onChange, name }: { on: boolean; disabled: boolean; onChange: (on: boolean) => void; name: string }) {
  const t = useT();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={t("{name}: on sale", { name })}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="flex min-h-11 items-center gap-2 rounded-full pr-1 text-sm text-gray-700 disabled:opacity-50"
    >
      <span className={`relative inline-flex h-6 w-11 flex-none items-center rounded-full transition-colors ${on ? "bg-green-600" : "bg-gray-300"}`}>
        <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${on ? "translate-x-5" : "translate-x-0.5"}`} />
      </span>
      {t("On sale")}
    </button>
  );
}

export default function Products() {
  const t = useT();
  const { shopId } = useParams<{ shopId: string }>();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [fbPageId, setFbPageId] = useState<string | undefined>();
  // The sheet: closed, a new product ("new"), or the product being edited
  const [editing, setEditing] = useState<Product | "new" | null>(null);
  // The editor keeps showing the last product while it slides away (it isn't cleared the moment it closes)
  const editorProduct = useRef<Product | null>(null);
  const pendingEdit = useRef<string | null>(null);
  const [focusStock, setFocusStock] = useState(false);
  if (editing !== null) editorProduct.current = editing === "new" ? null : editing;
  // Products being saved from the list (stock − / +, on sale): their buttons wait
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [menuFor, setMenuFor] = useState<string | null>(null);

  const load = useCallback(
    () =>
      apiClient
        .get(`/api/pagebot/shops/${shopId}/products`)
        .then((res) => setProducts(res.data || []))
        .catch((e) => setError(errorMessage(e)))
        .finally(() => setLoading(false)),
    [shopId]
  );

  useEffect(() => {
    void load();
    warnOnTabClose();
    // The Page id is needed for the per-product Messenger links
    apiClient
      .get(`/api/pagebot/shops/${shopId}`)
      .then((res) => setFbPageId(res.data?.fbPageId))
      .catch(() => undefined);
    // Links from Home: /products?filter=out, and &edit=<id> to open that product for refilling
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get("filter") as Filter | null;
    if (wanted && FILTERS.some((f) => f.filter === wanted)) setFilter(wanted);
    pendingEdit.current = params.get("edit");
  }, [shopId, load]);

  // Open the product the link asked for, once the list is here. The address loses "edit" so a reload or
  // Back doesn't open it again.
  useEffect(() => {
    const id = pendingEdit.current;
    if (!id || loading) return;
    pendingEdit.current = null;
    const url = new URL(window.location.href);
    url.searchParams.delete("edit");
    window.history.replaceState(window.history.state, "", url);
    const found = products.find((p) => p._id === id);
    if (found) {
      setFocusStock(true);
      setEditing(found);
    } else if (!error) {
      toast(t("That product isn't in your list any more."), "error");
    }
  }, [loading, products, error, t]);

  // Live: orders change stock (the bot sells, a cancel puts pieces back)
  useLive(["order"], () => void load(), 800);

  // Close the "⋯" menu on a tap elsewhere or Escape
  useEffect(() => {
    if (!menuFor) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target as Element).closest?.("[data-product-menu]")) setMenuFor(null);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [menuFor]);

  const counts = useMemo(() => Object.fromEntries(FILTERS.map(({ filter: f }) => [f, products.filter((p) => matches(p, f)).length])) as Record<Filter, number>, [products]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return products.filter(
      (p) => matches(p, filter) && (!q || p.name.toLowerCase().includes(q) || p.colors.some((c) => c.toLowerCase().includes(q)) || p.description.toLowerCase().includes(q))
    );
  }, [products, filter, query]);

  /** A quick change from the list, saved at once. */
  const quickSave = async (p: Product, change: Record<string, unknown>, done: string) => {
    setBusy((b) => new Set(b).add(p._id));
    setError("");
    try {
      const res = await apiClient.patch(`/api/pagebot/shops/${shopId}/products/${p._id}`, change);
      setProducts((list) => list.map((x) => (x._id === p._id ? res.data : x)));
      toast(done);
    } catch (err: any) {
      setError(errorMessage(err));
      // The bot sold some meanwhile: show the real stock
      if (err?.response?.status === 409) void load();
    } finally {
      setBusy((b) => {
        const left = new Set(b);
        left.delete(p._id);
        return left;
      });
    }
  };

  // One number of stock: change it here, with the number seen, so a piece the bot just sold isn't put back
  const changeStock = (p: Product, by: number) =>
    void quickSave(p, { stock: Math.max(0, p.stock + by), expectedStock: p.stock }, tNow("{name}: {n} in stock", { name: p.name, n: Math.max(0, p.stock + by) }));

  /** m.me link that opens the Page's chat; the bot then knows the customer asks about this product. */
  const copyMessengerLink = async (p: Product) => {
    if (!fbPageId) return;
    const link = `https://m.me/${fbPageId}?ref=p_${p._id}`;
    try {
      await navigator.clipboard.writeText(link);
      toast(tNow("Messenger link copied. Put it under this product's post or ad."));
    } catch {
      // Copying is blocked (an older phone browser, no permission): show the link to copy by hand
      await showLink({ title: tNow("Copy this link"), body: tNow("Copying was blocked by the browser. Select the link and copy it."), link });
    }
  };

  const remove = async (p: Product) => {
    if (
      !(await askConfirm({
        title: tNow("Delete “{name}”?", { name: p.name }),
        body: tNow("The bot stops selling it. Its past orders stay. This can't be undone (to stop selling for a while, turn off “On sale” instead)."),
        confirmLabel: tNow("Delete product"),
        danger: true,
      }))
    )
      return;
    try {
      await apiClient.delete(`/api/pagebot/shops/${shopId}/products/${p._id}`);
      toast(tNow("Product deleted"));
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title={t("Products")}
        description={t("The bot only sells what is here, at these prices. Photos help it recognise screenshots customers send.")}
        actions={
          <Button onClick={() => setEditing("new")}>
            <Plus className="h-5 w-5" aria-hidden /> {t("Add product")}
          </Button>
        }
      />

      {error ? <Notice tone="error" className="mb-3">{error}</Notice> : null}

      {products.length ? (
        <div className="mb-4 space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-gray-400" aria-hidden />
            <input type="search" className={`${inputClass} !pl-10`} placeholder={t("Search products")} aria-label={t("Search products")} value={query} onChange={(e) => setQuery(e.target.value)} />
            {query ? (
              <button type="button" aria-label={t("Clear search")} onClick={() => setQuery("")} className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-gray-500 hover:bg-gray-100">
                <X className="h-4 w-4" aria-hidden />
              </button>
            ) : null}
          </div>
          <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0" role="tablist" aria-label={t("Show products")}>
            <div className="flex w-max gap-2">
              {FILTERS.map(({ filter: f, label }) => {
                const active = filter === f;
                return (
                  <button
                    key={f}
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFilter(f)}
                    className={`flex min-h-10 items-center gap-1.5 rounded-full border px-4 text-sm font-medium ${active ? "border-blue-600 bg-blue-600 text-white" : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50"}`}
                  >
                    {t(label)}
                    {counts[f] ? <span className={`rounded-full px-1.5 text-xs ${active ? "bg-white/25" : f === "out" ? "bg-red-100 text-red-700" : "bg-gray-100"}`}>{counts[f]}</span> : null}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      {loading ? <Skeleton rows={3} className="h-28" /> : null}
      {!loading && !products.length ? (
        <EmptyState
          icon="👗"
          title={t("No products yet")}
          body={t("Add the clothes you sell. The bot only sells what is listed here, at these prices.")}
          action={<Button onClick={() => setEditing("new")}><Plus className="h-5 w-5" aria-hidden /> {t("Add your first product")}</Button>}
        />
      ) : null}
      {!loading && products.length && !shown.length ? (
        <EmptyState icon="🔍" title={query ? t("No products match “{q}”", { q: query.trim() }) : t("Nothing here")} body={filter === "all" ? undefined : t("Try the All filter.")} />
      ) : null}

      <ul className="grid gap-3 md:grid-cols-2">
        {shown.map((p) => {
          const saving = busy.has(p._id);
          const perVariant = Boolean(p.variantStock?.length);
          return (
            <li key={p._id} className={`pb-appear rounded-xl border border-gray-200 bg-white p-3 shadow-sm ${p.active ? "" : "bg-gray-50"}`}>
              <div className="flex gap-3">
                <button type="button" onClick={() => setEditing(p)} className="flex-none" aria-label={t("Edit {name}", { name: p.name })}>
                  {p.imageUrls[0] ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.imageUrls[0]} alt="" className={`h-20 w-20 rounded-lg object-cover ${p.active ? "" : "opacity-60 grayscale"}`} />
                  ) : (
                    <div className="flex h-20 w-20 items-center justify-center rounded-lg bg-gray-100 text-xs text-gray-400">{t("No photo")}</div>
                  )}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <button type="button" onClick={() => setEditing(p)} className="min-w-0 text-left text-base font-semibold hover:underline [overflow-wrap:anywhere]">
                      {p.name}
                    </button>
                    <div className="relative flex-none" data-product-menu>
                      <button
                        type="button"
                        aria-label={t("More for {name}", { name: p.name })}
                        aria-expanded={menuFor === p._id}
                        onClick={() => setMenuFor((m) => (m === p._id ? null : p._id))}
                        className="-mr-1 -mt-1 flex h-10 w-10 items-center justify-center rounded-full text-gray-600 hover:bg-gray-100"
                      >
                        <MoreHorizontal className="h-5 w-5" aria-hidden />
                      </button>
                      {menuFor === p._id ? (
                        <div role="menu" data-state="open" className="pb-menu absolute right-0 top-full z-30 mt-1 w-60 rounded-xl border border-gray-200 bg-white p-1 shadow-lg">
                          <button role="menuitem" className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left hover:bg-gray-50" onClick={() => { setMenuFor(null); setEditing(p); }}>
                            <Pencil className="h-4 w-4" aria-hidden /> {t("Edit")}
                          </button>
                          {fbPageId ? (
                            <button role="menuitem" className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left hover:bg-gray-50" onClick={() => { setMenuFor(null); void copyMessengerLink(p); }}>
                              <Link2 className="h-4 w-4" aria-hidden /> {t("Copy Messenger link")}
                            </button>
                          ) : null}
                          <button role="menuitem" className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-red-700 hover:bg-red-50" onClick={() => { setMenuFor(null); void remove(p); }}>
                            <Trash2 className="h-4 w-4" aria-hidden /> {t("Delete")}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2">
                    <span className="text-base font-medium">৳{p.price.toLocaleString("en-IN")}</span>
                    <StockBadge p={p} />
                  </div>
                  {p.sizes.length || p.colors.length ? (
                    <div className="mt-1 truncate text-sm text-gray-600">{[p.sizes.join(" · "), p.colors.join(" · ")].filter(Boolean).join("  |  ")}</div>
                  ) : null}
                  {perVariant ? (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {p.variantStock!.map((v) => (
                        <span key={`${v.size}|${v.color}`} className={`rounded px-1.5 text-xs ${v.stock === 0 ? "bg-red-50 text-red-700" : "bg-gray-100 text-gray-700"}`}>
                          {[v.size, v.color].filter(Boolean).join("/")}: {v.stock}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Quick changes */}
              <div className="mt-3 flex items-center justify-between gap-2 border-t border-gray-100 pt-2">
                {perVariant ? (
                  <Button variant="ghost" size="sm" onClick={() => setEditing(p)}>
                    {t("Change stock")}
                  </Button>
                ) : (
                  <div className="flex items-center gap-1" aria-label={t("Stock of {name}", { name: p.name })}>
                    <button type="button" aria-label={t("One less in stock")} disabled={saving || p.stock === 0} onClick={() => changeStock(p, -1)} className="flex h-11 w-11 items-center justify-center rounded-full border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-40">
                      <Minus className="h-4 w-4" aria-hidden />
                    </button>
                    <span className="w-12 text-center text-base font-semibold tabular-nums" aria-live="polite">{p.stock}</span>
                    <button type="button" aria-label={t("One more in stock")} disabled={saving} onClick={() => changeStock(p, 1)} className="flex h-11 w-11 items-center justify-center rounded-full border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-40">
                      <Plus className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                )}
                <SaleSwitch
                  name={p.name}
                  on={p.active}
                  disabled={saving}
                  onChange={(on) => void quickSave(p, { active: on }, on ? t("{name} is on sale", { name: p.name }) : t("{name} is off sale: the bot won't sell it", { name: p.name }))}
                />
              </div>
            </li>
          );
        })}
      </ul>

      <ProductEditor
        shopId={shopId}
        open={editing !== null}
        product={editorProduct.current}
        focusStock={focusStock}
        onClose={() => {
          setEditing(null);
          setFocusStock(false);
        }}
        onSaved={() => void load()}
      />
    </div>
  );
}
