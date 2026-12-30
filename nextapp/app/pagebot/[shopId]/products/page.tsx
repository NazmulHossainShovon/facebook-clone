"use client";

import { EmptyState, Skeleton } from "components/pagebot/ui/primitives";
import { useParams } from "next/navigation";
import { FormEvent, useContext, useEffect, useRef, useState } from "react";
import apiClient from "../../../lib/api-client";
import { Store } from "../../../lib/store";
import { uploadToS3 } from "utils/uploadToS3";
import {
  Product,
  VariantStock,
  errorMessage,
  inputClass,
  labelClass,
  primaryButton,
  secondaryButton,
} from "components/pagebot/types";
import { setUnsaved, warnOnTabClose } from "components/pagebot/unsaved";
import { MAX_PHOTO_BYTES, shrinkImage } from "components/pagebot/shrinkImage";
import { askConfirm, showLink } from "components/pagebot/ui/dialogs";
import { toast } from "components/pagebot/ui/toast";

type Draft = {
  name: string;
  description: string;
  price: string;
  sizes: string;
  colors: string;
  stock: string;
  /** Stock is kept per size/color instead of one number. */
  perVariant: boolean;
  /** Stock per size/color, keyed "size|color" (as typed, so the inputs can be empty). */
  variantStock: Record<string, string>;
  imageUrls: string[];
  active: boolean;
};

const emptyDraft: Draft = {
  name: "",
  description: "",
  price: "",
  sizes: "",
  colors: "",
  stock: "0",
  perVariant: false,
  variantStock: {},
  imageUrls: [],
  active: true,
};

const toList = (value: string) =>
  value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const variantKey = (size: string, color: string) => `${size}|${color}`;
const pieces = (value: string | undefined) => Math.max(0, Math.floor(Number(value) || 0));

/** Every size/color pair of the draft ("" stands for "none" when the product has no sizes or no colors). */
function combos(draft: Pick<Draft, "sizes" | "colors">): { size: string; color: string }[] {
  const sizes = toList(draft.sizes);
  const colors = toList(draft.colors);
  return (sizes.length ? sizes : [""]).flatMap((size) => (colors.length ? colors : [""]).map((color) => ({ size, color })));
}

/** The draft's stock per size/color, as the server stores it. */
const variantList = (draft: Draft): VariantStock[] =>
  combos(draft).map(({ size, color }) => ({ size, color, stock: pieces(draft.variantStock[variantKey(size, color)]) }));

const asInputs = (list: VariantStock[] = []) =>
  Object.fromEntries(list.map((v) => [variantKey(v.size, v.color), String(v.stock)]));

export default function Products() {
  const { shopId } = useParams<{ shopId: string }>();
  const {
    state: { userInfo },
  } = useContext(Store);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  // The stock when the edit form opened: the bot may sell some while the form is open
  const [loadedStock, setLoadedStock] = useState<number | null>(null);
  // ...and its stock per size/color then (JSON), to send it only when the owner changed it
  const [loadedVariants, setLoadedVariants] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  // The draft as it was when the form opened: anything different is unsaved work
  const [baseline, setBaseline] = useState<Draft>(emptyDraft);
  const [imageUrlInput, setImageUrlInput] = useState("");
  const [uploading, setUploading] = useState<number | null>(null);
  // Changes each time the form is opened for another product: a photo that finishes uploading after that
  // belongs to the old form and is dropped, never added to the wrong product
  const formGeneration = useRef(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [fbPageId, setFbPageId] = useState<string | undefined>();
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const load = () =>
    apiClient
      .get(`/api/pagebot/shops/${shopId}/products`)
      .then((res) => setProducts(res.data || []))
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));

  useEffect(() => {
    // The Page id is needed for the per-product Messenger links
    apiClient
      .get(`/api/pagebot/shops/${shopId}`)
      .then((res) => setFbPageId(res.data?.fbPageId))
      .catch(() => undefined);
  }, [shopId]);

  /** m.me link that opens the Page's chat; the bot then knows the customer asks about this product. */
  const copyMessengerLink = async (p: Product) => {
    if (!fbPageId) return;
    const link = `https://m.me/${fbPageId}?ref=p_${p._id}`;
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      // Copying is blocked (an older phone browser, no permission): show the link to copy by hand
      await showLink({ title: "Copy this link", body: "Copying was blocked by the browser. Select the link and copy it.", link });
      return;
    }
    toast("Messenger link copied");
    setCopiedId(p._id);
    setTimeout(() => setCopiedId((id) => (id === p._id ? null : id)), 2000);
  };

  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline) || Boolean(imageUrlInput.trim());
  useEffect(() => {
    warnOnTabClose();
    return () => setUnsaved("product-draft", false);
  }, []);
  useEffect(() => setUnsaved("product-draft", dirty), [dirty]);

  /** Asks before throwing away a half-filled form. */
  const okToDiscard = async () =>
    !dirty ||
    askConfirm({ title: "Discard your changes?", body: "The changes in the product form will be lost.", confirmLabel: "Discard", cancelLabel: "Keep editing", danger: true });

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  const startEdit = async (p: Product) => {
    if (editingId === p._id || !(await okToDiscard())) return;
    formGeneration.current += 1;
    setEditingId(p._id);
    setLoadedStock(p.stock);
    setLoadedVariants(JSON.stringify(p.variantStock ?? []));
    const loaded: Draft = {
      name: p.name,
      description: p.description,
      price: String(p.price),
      sizes: p.sizes.join(", "),
      colors: p.colors.join(", "),
      stock: String(p.stock),
      perVariant: Boolean(p.variantStock?.length),
      variantStock: asInputs(p.variantStock),
      imageUrls: p.imageUrls,
      active: p.active,
    };
    setDraft(loaded);
    setBaseline(loaded);
    setImageUrlInput("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const reset = () => {
    formGeneration.current += 1;
    setEditingId(null);
    setLoadedStock(null);
    setLoadedVariants(null);
    setDraft(emptyDraft);
    setBaseline(emptyDraft);
    setImageUrlInput("");
  };

  const addImageUrl = () => {
    const url = imageUrlInput.trim();
    if (!url) return;
    setDraft({ ...draft, imageUrls: [...draft.imageUrls, url] });
    setImageUrlInput("");
  };

  const upload = async (picked: File | undefined) => {
    if (!picked) return;
    const generation = formGeneration.current;
    setUploading(0);
    setError("");
    try {
      const file = await shrinkImage(picked);
      if (file.size > MAX_PHOTO_BYTES) throw new Error("This photo is too large (over 10 MB). Please pick a smaller one.");
      const { imageUrl } = await uploadToS3(file, userInfo?.name || "pagebot", (percent) => setUploading(Math.round(percent)));
      if (formGeneration.current !== generation) {
        setError("The photo finished uploading after you opened another product, so it was not added. Upload it again.");
        return;
      }
      setDraft((d) => ({ ...d, imageUrls: [...d.imageUrls, imageUrl] }));
    } catch (err) {
      setError(errorMessage(err, "Upload failed"));
    } finally {
      setUploading(null);
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError("");
    const body = {
      name: draft.name.trim(),
      description: draft.description,
      price: Number(draft.price),
      sizes: toList(draft.sizes),
      colors: toList(draft.colors),
      imageUrls: draft.imageUrls,
      active: draft.active,
    };
    const variants = draft.perVariant ? variantList(draft) : [];
    const stock = draft.perVariant ? variants.reduce((sum, v) => sum + v.stock, 0) : pieces(draft.stock);
    try {
      if (editingId) {
        // Send the stock only if the owner changed it, with the number they started from: saving a price
        // change must not put back pieces the bot sold while the form was open
        const variantsChanged = JSON.stringify(variants) !== loadedVariants;
        const stockChanged = loadedStock === null || stock !== loadedStock || variantsChanged;
        const stockChange = stockChanged
          ? { stock, variantStock: variants, expectedStock: loadedStock ?? undefined }
          : {};
        await apiClient.patch(`/api/pagebot/shops/${shopId}/products/${editingId}`, { ...body, ...stockChange });
      } else await apiClient.post(`/api/pagebot/shops/${shopId}/products`, { ...body, stock, variantStock: variants });
      toast(editingId ? "Product saved" : "Product added");
      reset();
      await load();
    } catch (err) {
      setError(errorMessage(err));
      // The stock changed meanwhile: show the real number so the owner can decide and save again
      const current = (err as { response?: { status?: number; data?: { stock?: number; variantStock?: VariantStock[] } } }).response;
      if (current?.status === 409 && typeof current.data?.stock === "number") {
        const fresh = current.data;
        const freshStock = current.data.stock;
        setLoadedStock(freshStock);
        setLoadedVariants(JSON.stringify(fresh.variantStock ?? []));
        setDraft((d) => ({
          ...d,
          stock: String(freshStock),
          ...(fresh.variantStock?.length ? { variantStock: { ...d.variantStock, ...asInputs(fresh.variantStock) } } : {}),
        }));
        load();
      }
    } finally {
      setSaving(false);
    }
  };

  const remove = async (p: Product) => {
    if (
      !(await askConfirm({
        title: `Delete “${p.name}”?`,
        body: "The bot stops selling it. Its past orders stay. This can't be undone (to stop selling for a while, turn it off instead).",
        confirmLabel: "Delete product",
        danger: true,
      }))
    )
      return;
    try {
      await apiClient.delete(`/api/pagebot/shops/${shopId}/products/${p._id}`);
      if (editingId === p._id) reset();
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Products</h1>
        <p className="text-sm text-gray-600">
          The bot only sells what is here, at these prices. Photos help it recognise screenshots customers send.
        </p>
      </div>

      {error ? <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div> : null}

      <form onSubmit={save} className="space-y-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm md:p-5">
        <h2 className="text-lg font-semibold">{editingId ? "Edit product" : "Add product"}</h2>
        <div className="grid gap-4 md:grid-cols-3">
          <div className="md:col-span-2">
            <label htmlFor="product-name" className={labelClass}>Name</label>
            <input id="product-name" className={inputClass} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Red cotton kurti" />
          </div>
          <div>
            <label htmlFor="product-price" className={labelClass}>Price (৳)</label>
            <input id="product-price" className={inputClass} type="number" min={0} value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value })} />
          </div>
        </div>
        <div>
          <label htmlFor="product-description" className={labelClass}>Description</label>
          <textarea
            id="product-description"
            className={`${inputClass} h-20`}
            value={draft.description}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            placeholder="Fabric, measurements, what makes it special"
          />
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <div>
            <label htmlFor="product-sizes" className={labelClass}>Sizes (comma separated)</label>
            <input id="product-sizes" className={inputClass} value={draft.sizes} onChange={(e) => setDraft({ ...draft, sizes: e.target.value })} placeholder="S, M, L, XL" />
          </div>
          <div>
            <label htmlFor="product-colors" className={labelClass}>Colors (comma separated)</label>
            <input id="product-colors" className={inputClass} value={draft.colors} onChange={(e) => setDraft({ ...draft, colors: e.target.value })} placeholder="Red, Maroon" />
          </div>
          <div>
            <label htmlFor="product-stock" className={labelClass}>Stock</label>
            {draft.perVariant ? (
              <div className="rounded border bg-gray-50 px-3 py-2 text-sm">{variantList(draft).reduce((sum, v) => sum + v.stock, 0)} in total</div>
            ) : (
              <input id="product-stock" className={inputClass} type="number" min={0} value={draft.stock} onChange={(e) => setDraft({ ...draft, stock: e.target.value })} />
            )}
          </div>
        </div>

        {toList(draft.sizes).length || toList(draft.colors).length ? (
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.perVariant}
                onChange={(e) => setDraft({ ...draft, perVariant: e.target.checked })}
              />
              Stock per size/color (the bot won&apos;t sell a size or color that is sold out)
            </label>
            {draft.perVariant ? (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                {combos(draft).map(({ size, color }) => {
                  const key = variantKey(size, color);
                  const label = [size, color].filter(Boolean).join(" / ");
                  return (
                    <label key={key} className="flex items-center gap-2 rounded border p-2 text-sm">
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
                      <input
                        className="min-h-10 w-20 rounded-lg border border-gray-300 px-2 text-base md:text-sm"
                        type="number"
                        min={0}
                        aria-label={`Stock for ${label}`}
                        value={draft.variantStock[key] ?? ""}
                        placeholder="0"
                        onChange={(e) => setDraft({ ...draft, variantStock: { ...draft.variantStock, [key]: e.target.value } })}
                      />
                    </label>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        <div>
          <label className={labelClass}>Photos</label>
          <div className="mb-2 flex flex-wrap gap-2">
            {draft.imageUrls.map((url) => (
              <div key={url} className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={url} alt="" className="h-20 w-20 rounded border object-cover" />
                <button
                  type="button"
                  className="absolute -right-2 -top-2 rounded-full bg-red-600 px-1.5 text-xs text-white"
                  aria-label="Remove this photo"
                  onClick={() => setDraft({ ...draft, imageUrls: draft.imageUrls.filter((u) => u !== url) })}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className={`${secondaryButton} cursor-pointer`}>
              {uploading !== null ? `Uploading… ${uploading}%` : "Upload photo"}
              <input
                type="file"
                accept="image/*"
                className="hidden"
                disabled={uploading !== null}
                onChange={(e) => {
                  void upload(e.target.files?.[0]);
                  e.target.value = ""; // picking the same photo again works too
                }}
              />
            </label>
            <span className="text-xs text-gray-500">or</span>
            <input
              className={`${inputClass} max-w-sm`}
              value={imageUrlInput}
              onChange={(e) => setImageUrlInput(e.target.value)}
              placeholder="https://… image URL"
              aria-label="Image URL"
            />
            <button type="button" className={secondaryButton} onClick={addImageUrl}>
              Add URL
            </button>
          </div>
        </div>

        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />
          Active (the bot can sell it)
        </label>

        <div className="flex gap-2">
          <button className={primaryButton} disabled={saving || uploading !== null || !draft.name.trim() || draft.price === ""}>
            {saving ? "Saving…" : uploading !== null ? "Wait for the photo…" : editingId ? "Save changes" : "Add product"}
          </button>
          {editingId || dirty ? (
            <button type="button" className={secondaryButton} onClick={async () => (await okToDiscard()) && reset()}>
              Cancel
            </button>
          ) : null}
        </div>
      </form>

      {loading ? <Skeleton rows={2} className="h-24" /> : null}
      {!loading && !products.length ? (
        <EmptyState icon="👗" title="No products yet" body="Add the clothes you sell with the form above. The bot only sells what is listed here." />
      ) : null}

      <ul className="grid gap-3 md:grid-cols-2">
        {products.map((p) => (
          <li key={p._id} className={`flex gap-3 rounded-xl border border-gray-200 bg-white p-3 shadow-sm ${p.active ? "" : "opacity-60"}`}>
            {p.imageUrls[0] ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={p.imageUrls[0]} alt="" className="h-20 w-20 flex-none rounded object-cover" />
            ) : (
              <div className="flex h-20 w-20 flex-none items-center justify-center rounded bg-gray-100 text-xs text-gray-400">No photo</div>
            )}
            <div className="min-w-0 flex-1">
              <div className="font-semibold [overflow-wrap:anywhere]">{p.name}</div>
              <div className="text-sm">
                ৳{p.price} · <span className={p.stock > 0 ? "text-green-700" : "text-red-700"}>{p.stock > 0 ? `${p.stock} in stock` : "out of stock"}</span>
                {!p.active ? " · inactive" : ""}
              </div>
              <div className="truncate text-xs text-gray-500">{[p.sizes.join("/"), p.colors.join("/")].filter(Boolean).join(" · ")}</div>
              {p.variantStock?.length ? (
                <div className="text-xs text-gray-600 [overflow-wrap:anywhere]">
                  {p.variantStock.map((v) => (
                    <span key={variantKey(v.size, v.color)} className={`mr-2 ${v.stock > 0 ? "" : "text-red-700"}`}>
                      {[v.size, v.color].filter(Boolean).join("/")}: {v.stock}
                    </span>
                  ))}
                </div>
              ) : null}
              {/* Real buttons (36 px tall) instead of small text links, so a thumb hits the right one */}
              <div className="-ml-2 mt-2 flex flex-wrap gap-1 text-sm">
                <button className="min-h-9 rounded-lg px-2 font-medium text-blue-700 hover:bg-blue-50" onClick={() => startEdit(p)}>
                  Edit
                </button>
                <button className="min-h-9 rounded-lg px-2 font-medium text-red-700 hover:bg-red-50" onClick={() => remove(p)}>
                  Delete
                </button>
                {fbPageId ? (
                  <button
                    className="min-h-9 rounded-lg px-2 font-medium text-blue-700 hover:bg-blue-50"
                    title="Put this link under the product's post or ad: the bot will know which product the customer means"
                    onClick={() => copyMessengerLink(p)}
                  >
                    {copiedId === p._id ? "Link copied ✓" : "Copy Messenger link"}
                  </button>
                ) : null}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
