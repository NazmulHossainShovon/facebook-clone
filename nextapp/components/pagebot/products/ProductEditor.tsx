"use client";

// Add or edit one product, in a sheet over the list: full screen on phones, a panel on the right on laptops.
// The list stays where it was, so the owner doesn't lose their place after saving.
//
// Stock safety (unchanged from before): the stock is sent only if the owner changed it, together with the
// number they started from, so saving a price change can't put back pieces the bot sold meanwhile.

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { FormEvent, KeyboardEvent, useContext, useEffect, useRef, useState } from "react";
import { ImagePlus, Star, X } from "lucide-react";
import apiClient from "../../../app/lib/api-client";
import { Store } from "../../../app/lib/store";
import { uploadToS3 } from "utils/uploadToS3";
import { Product, VariantStock, errorMessage, inputClass, labelClass } from "../types";
import { setUnsaved } from "../unsaved";
import { MAX_PHOTO_BYTES, shrinkImage } from "../shrinkImage";
import { askConfirm } from "../ui/dialogs";
import { toast } from "../ui/toast";
import { Button } from "../ui/primitives";
import { tNow, useT } from "../i18n";

type Draft = {
  name: string;
  description: string;
  price: string;
  sizes: string[];
  colors: string[];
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
  sizes: [],
  colors: [],
  stock: "0",
  perVariant: false,
  variantStock: {},
  imageUrls: [],
  active: true,
};

const variantKey = (size: string, color: string) => `${size}|${color}`;
const pieces = (value: string | undefined) => Math.max(0, Math.floor(Number(value) || 0));

/** Every size/color pair of the draft ("" stands for "none" when the product has no sizes or no colors). */
function combos(draft: Pick<Draft, "sizes" | "colors">): { size: string; color: string }[] {
  return (draft.sizes.length ? draft.sizes : [""]).flatMap((size) => (draft.colors.length ? draft.colors : [""]).map((color) => ({ size, color })));
}

/** The draft's stock per size/color, as the server stores it. */
const variantList = (draft: Draft): VariantStock[] =>
  combos(draft).map(({ size, color }) => ({ size, color, stock: pieces(draft.variantStock[variantKey(size, color)]) }));

const asInputs = (list: VariantStock[] = []) => Object.fromEntries(list.map((v) => [variantKey(v.size, v.color), String(v.stock)]));

function draftOf(p: Product): Draft {
  return {
    name: p.name,
    description: p.description,
    price: String(p.price),
    sizes: p.sizes,
    colors: p.colors,
    stock: String(p.stock),
    perVariant: Boolean(p.variantStock?.length),
    variantStock: asInputs(p.variantStock),
    imageUrls: p.imageUrls,
    active: p.active,
  };
}

/** Sizes or colors as chips: type one and press Enter or comma; a pasted "S, M, L" becomes three. */
function ChipInput({ id, label, values, onChange, placeholder, suggestions = [] }: {
  id: string;
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  placeholder: string;
  suggestions?: string[];
}) {
  const t = useT();
  const [text, setText] = useState("");
  const add = (raw: string) => {
    const fresh = raw.split(",").map((s) => s.trim()).filter((s) => s && !values.some((v) => v.toLowerCase() === s.toLowerCase()));
    if (fresh.length) onChange([...values, ...fresh]);
    setText("");
  };
  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add(text);
    } else if (e.key === "Backspace" && !text && values.length) onChange(values.slice(0, -1));
  };
  const unused = suggestions.filter((s) => !values.some((v) => v.toLowerCase() === s.toLowerCase()));
  return (
    <div>
      <label htmlFor={id} className={labelClass}>{label}</label>
      <div className="flex min-h-11 flex-wrap items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-2 py-1.5 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100">
        {values.map((v) => (
          <span key={v} className="flex items-center gap-1 rounded-full bg-gray-100 py-0.5 pl-2.5 pr-1 text-sm">
            {v}
            <button type="button" aria-label={t("Remove {value}", { value: v })} onClick={() => onChange(values.filter((x) => x !== v))} className="flex h-6 w-6 items-center justify-center rounded-full text-gray-500 hover:bg-gray-200">
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </span>
        ))}
        <input
          id={id}
          className="min-w-[6rem] flex-1 border-0 bg-transparent px-1 text-base outline-none md:text-sm"
          value={text}
          placeholder={values.length ? "" : placeholder}
          onChange={(e) => (e.target.value.includes(",") ? add(e.target.value) : setText(e.target.value))}
          onKeyDown={keyDown}
          onBlur={() => text.trim() && add(text)}
        />
      </div>
      {unused.length ? (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {unused.map((s) => (
            <button key={s} type="button" onClick={() => onChange([...values, s])} className="min-h-8 rounded-full border border-dashed border-gray-300 px-2.5 text-sm text-gray-600 hover:bg-gray-50">
              + {s}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const SIZE_SUGGESTIONS = ["S", "M", "L", "XL", "XXL"];

export default function ProductEditor({
  shopId,
  open,
  product,
  onClose,
  onSaved,
  focusStock = false,
}: {
  shopId: string;
  open: boolean;
  /** The product to edit; null to add a new one. */
  product: Product | null;
  onClose: () => void;
  /** After a save or a stock clash: the list reloads. */
  onSaved: () => void;
  /** Opened to refill stock (from Home): start in the stock box instead of at the top. */
  focusStock?: boolean;
}) {
  const t = useT();
  const {
    state: { userInfo },
  } = useContext(Store);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  // The draft as it was when the sheet opened: anything different is unsaved work
  const [baseline, setBaseline] = useState<Draft>(emptyDraft);
  // The stock when the sheet opened, and its stock per size/color then (JSON): the bot may sell some meanwhile
  const [loadedStock, setLoadedStock] = useState<number | null>(null);
  const [loadedVariants, setLoadedVariants] = useState<string | null>(null);
  const [imageUrlInput, setImageUrlInput] = useState("");
  const [showUrl, setShowUrl] = useState(false);
  const [uploading, setUploading] = useState<number | null>(null);
  // Changes each time the sheet opens: a photo that finishes uploading after that is dropped, never added
  // to the wrong product
  const generation = useRef(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const stockBox = useRef<HTMLFieldSetElement>(null);
  const [stockHighlight, setStockHighlight] = useState(false);

  /** The box to type in: a sold-out size/color first, else the first one, or the single stock number. */
  const stockInput = (): HTMLInputElement | null => {
    const inputs = Array.from(stockBox.current?.querySelectorAll<HTMLInputElement>('input[type="number"]') ?? []);
    return inputs.find((i) => !Number(i.value)) ?? inputs[0] ?? null;
  };

  // Opened to refill: once the sheet has slid in (and the product's sizes are drawn), bring the stock box
  // into view, put the cursor in it and mark it briefly
  useEffect(() => {
    if (!open || !focusStock) return;
    const scroll = setTimeout(() => {
      stockBox.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      const input = stockInput();
      input?.focus({ preventScroll: true });
      input?.select();
      setStockHighlight(true);
    }, 320);
    const unmark = setTimeout(() => setStockHighlight(false), 2200);
    return () => {
      clearTimeout(scroll);
      clearTimeout(unmark);
      setStockHighlight(false);
    };
  }, [open, focusStock]);

  useEffect(() => {
    if (!open) return;
    generation.current += 1;
    const loaded = product ? draftOf(product) : emptyDraft;
    setDraft(loaded);
    setBaseline(loaded);
    setLoadedStock(product ? product.stock : null);
    setLoadedVariants(product ? JSON.stringify(product.variantStock ?? []) : null);
    setImageUrlInput("");
    setShowUrl(false);
    setError("");
    // Only when the sheet opens or switches product, not when the list refreshes underneath
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, product?._id]);

  const dirty = open && (JSON.stringify(draft) !== JSON.stringify(baseline) || Boolean(imageUrlInput.trim()));
  useEffect(() => {
    setUnsaved("product-draft", dirty);
    return () => setUnsaved("product-draft", false);
  }, [dirty]);

  const close = async () => {
    if (
      dirty &&
      !(await askConfirm({ title: tNow("Discard your changes?"), body: tNow("The changes to this product will be lost."), confirmLabel: tNow("Discard"), cancelLabel: tNow("Keep editing"), danger: true }))
    )
      return;
    generation.current += 1;
    onClose();
  };

  const set = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }));

  const addImageUrl = () => {
    const url = imageUrlInput.trim();
    if (!url) return;
    set({ imageUrls: [...draft.imageUrls, url] });
    setImageUrlInput("");
  };

  const upload = async (picked: File | undefined) => {
    if (!picked) return;
    const startedIn = generation.current;
    setUploading(0);
    setError("");
    try {
      const file = await shrinkImage(picked);
      if (file.size > MAX_PHOTO_BYTES) throw new Error(tNow("This photo is too large (over 10 MB). Please pick a smaller one."));
      const { imageUrl } = await uploadToS3(file, userInfo?.name || "pagebot", (percent) => setUploading(Math.round(percent)));
      if (generation.current !== startedIn) return; // the sheet was closed or opened for another product
      setDraft((d) => ({ ...d, imageUrls: [...d.imageUrls, imageUrl] }));
    } catch (err) {
      if (generation.current === startedIn) setError(errorMessage(err, tNow("Upload failed")));
    } finally {
      if (generation.current === startedIn) setUploading(null);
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
      sizes: draft.sizes,
      colors: draft.colors,
      imageUrls: draft.imageUrls,
      active: draft.active,
    };
    const variants = draft.perVariant ? variantList(draft) : [];
    const stock = draft.perVariant ? variants.reduce((sum, v) => sum + v.stock, 0) : pieces(draft.stock);
    try {
      if (product) {
        const variantsChanged = JSON.stringify(variants) !== loadedVariants;
        const stockChanged = loadedStock === null || stock !== loadedStock || variantsChanged;
        const stockChange = stockChanged
          ? {
              stock,
              variantStock: variants,
              expectedStock: loadedStock ?? undefined,
              // Per size/color too: the total alone can match while a size sold and another came back
              expectedVariantStock: loadedVariants ? (JSON.parse(loadedVariants) as VariantStock[]) : undefined,
            }
          : {};
        await apiClient.patch(`/api/pagebot/shops/${shopId}/products/${product._id}`, { ...body, ...stockChange });
      } else await apiClient.post(`/api/pagebot/shops/${shopId}/products`, { ...body, stock, variantStock: variants });
      toast(product ? tNow("Product saved") : tNow("Product added"));
      setBaseline(draft); // nothing unsaved now, so closing doesn't ask
      generation.current += 1;
      onSaved();
      onClose();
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
        onSaved();
      }
    } finally {
      setSaving(false);
    }
  };

  const total = variantList(draft).reduce((sum, v) => sum + v.stock, 0);
  const hasVariants = draft.sizes.length > 0 || draft.colors.length > 0;
  // Whole taka only (the server refuses decimals)
  const wholePrice = draft.price === "" || Number.isInteger(Number(draft.price));
  const canSave = !saving && uploading === null && draft.name.trim() !== "" && draft.price !== "" && wholePrice;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => (o ? undefined : void close())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="pb-overlay fixed inset-0 z-50 bg-black/40" />
        <DialogPrimitive.Content
          className="pb-sheet fixed inset-0 z-50 flex flex-col bg-white shadow-xl focus:outline-none md:inset-y-0 md:left-auto md:right-0 md:w-full md:max-w-xl"
          onOpenAutoFocus={(e) => {
            // Refilling: the cursor goes into the stock box once the product has loaded (the effect below)
            if (focusStock) e.preventDefault();
          }}
          onPointerDownOutside={(e) => {
            // A tap outside asks (via close) instead of losing the form silently
            e.preventDefault();
            void close();
          }}
          // Focus moving out is not leaving: the "Discard your changes?" dialog takes focus while it asks
          onFocusOutside={(e) => e.preventDefault()}
        >
          <form onSubmit={save} className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-gray-200 px-4 py-3">
              <DialogPrimitive.Title className="text-lg font-semibold">{product ? t("Edit product") : t("Add product")}</DialogPrimitive.Title>
              <DialogPrimitive.Description className="sr-only">{t("Name, price, sizes, colors, stock and photos the bot sells from.")}</DialogPrimitive.Description>
              <button type="button" aria-label={t("Close")} onClick={() => void close()} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-gray-100">
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
              {error ? <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div> : null}

              {/* Photos first: the bot uses them to recognise screenshots customers send */}
              <div>
                <span className={labelClass}>{t("Photos")}</span>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {draft.imageUrls.map((url, i) => (
                    <div key={url} className="group relative aspect-square">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={url} alt="" className="h-full w-full rounded-lg border border-gray-200 object-cover" />
                      {i === 0 ? (
                        <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 text-xs text-white">{t("Cover")}</span>
                      ) : (
                        <button
                          type="button"
                          aria-label={t("Make this the cover photo")}
                          title={t("Make cover")}
                          onClick={() => set({ imageUrls: [url, ...draft.imageUrls.filter((u) => u !== url)] })}
                          className="absolute bottom-1 left-1 flex h-8 w-8 items-center justify-center rounded-full bg-white/90 text-gray-700 shadow"
                        >
                          <Star className="h-4 w-4" aria-hidden />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={t("Remove this photo")}
                        onClick={() => set({ imageUrls: draft.imageUrls.filter((u) => u !== url) })}
                        className="absolute right-1 top-1 flex h-8 w-8 items-center justify-center rounded-full bg-white/90 text-gray-700 shadow hover:text-red-700"
                      >
                        <X className="h-4 w-4" aria-hidden />
                      </button>
                    </div>
                  ))}
                  <label className={`flex aspect-square cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-gray-300 text-sm text-gray-600 hover:bg-gray-50 ${uploading !== null ? "pointer-events-none opacity-70" : ""}`}>
                    <ImagePlus className="h-6 w-6" aria-hidden />
                    {uploading !== null ? `${uploading}%` : t("Add photo")}
                    <input
                      type="file"
                      accept="image/*"
                      className="sr-only"
                      disabled={uploading !== null}
                      onChange={(e) => {
                        void upload(e.target.files?.[0]);
                        e.target.value = ""; // picking the same photo again works too
                      }}
                    />
                  </label>
                </div>
                {showUrl ? (
                  <div className="mt-2 flex gap-2">
                    <input className={inputClass} value={imageUrlInput} onChange={(e) => setImageUrlInput(e.target.value)} placeholder={t("https://… image link")} aria-label={t("Image link")} />
                    <Button type="button" variant="secondary" onClick={addImageUrl}>{t("Add")}</Button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setShowUrl(true)} className="mt-1 min-h-9 text-sm text-blue-700 hover:underline">
                    {t("Or add a photo by its link")}
                  </button>
                )}
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label htmlFor="product-name" className={labelClass}>{t("Name")}</label>
                  <input id="product-name" className={inputClass} value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder={t("Red cotton kurti")} />
                </div>
                <div>
                  <label htmlFor="product-price" className={labelClass}>{t("Price (৳)")}</label>
                  <input id="product-price" className={inputClass} type="number" inputMode="numeric" min={0} step={1} value={draft.price} onChange={(e) => set({ price: e.target.value })} aria-invalid={!wholePrice} />
                  {!wholePrice && <p className="mt-1 text-sm text-red-600">{t("Whole taka only, no paisa.")}</p>}
                </div>
              </div>

              <div>
                <label htmlFor="product-description" className={labelClass}>{t("Description")}</label>
                <textarea id="product-description" className={`${inputClass} h-24`} value={draft.description} onChange={(e) => set({ description: e.target.value })} placeholder={t("Fabric, measurements, what makes it special")} />
                <p className="mt-1 text-sm text-gray-500">{t("The bot answers questions from this, so add what customers usually ask.")}</p>
              </div>

              <ChipInput id="product-sizes" label={t("Sizes")} values={draft.sizes} onChange={(sizes) => set({ sizes })} placeholder={t("Type a size, press Enter")} suggestions={SIZE_SUGGESTIONS} />
              <ChipInput id="product-colors" label={t("Colors")} values={draft.colors} onChange={(colors) => set({ colors })} placeholder={t("Type a color, press Enter")} />

              <fieldset
                ref={stockBox}
                className={`space-y-3 rounded-xl border p-3 transition-[box-shadow,border-color] duration-500 ${stockHighlight ? "border-blue-400 ring-4 ring-blue-100" : "border-gray-200"}`}
              >
                <legend className="px-1 text-sm font-medium text-gray-800">{t("Stock")}</legend>
                {hasVariants ? (
                  <div className="flex gap-1 rounded-lg bg-gray-100 p-1" role="radiogroup" aria-label={t("How stock is counted")}>
                    {[
                      { value: false, label: "One number" },
                      { value: true, label: "Per size / color" },
                    ].map((o) => (
                      <button
                        key={o.label}
                        type="button"
                        role="radio"
                        aria-checked={draft.perVariant === o.value}
                        onClick={() => set({ perVariant: o.value })}
                        className={`min-h-9 flex-1 rounded-md text-sm font-medium ${draft.perVariant === o.value ? "bg-white shadow-sm" : "text-gray-600"}`}
                      >
                        {t(o.label)}
                      </button>
                    ))}
                  </div>
                ) : null}
                {draft.perVariant && hasVariants ? (
                  <>
                    <p className="text-sm text-gray-600">{t("The bot won't sell a size or color that is sold out. {n} in total.", { n: total })}</p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {combos(draft).map(({ size, color }) => {
                        const key = variantKey(size, color);
                        const label = [size, color].filter(Boolean).join(" / ");
                        return (
                          <label key={key} className="flex items-center gap-2 rounded-lg border border-gray-200 p-2 text-sm">
                            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
                            <input
                              className="min-h-10 w-16 rounded-lg border border-gray-300 px-2 text-base md:text-sm"
                              type="number"
                              inputMode="numeric"
                              min={0}
                              aria-label={t("Stock for {label}", { label })}
                              value={draft.variantStock[key] ?? ""}
                              placeholder="0"
                              onChange={(e) => set({ variantStock: { ...draft.variantStock, [key]: e.target.value } })}
                            />
                          </label>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <div className="flex items-center gap-2">
                    <label htmlFor="product-stock" className="text-sm text-gray-700">{t("Pieces in stock")}</label>
                    <input id="product-stock" className={`${inputClass} !w-28`} type="number" inputMode="numeric" min={0} value={draft.stock} onChange={(e) => set({ stock: e.target.value })} />
                  </div>
                )}
              </fieldset>

              <label className="flex items-start gap-3 rounded-xl border border-gray-200 p-3">
                <input type="checkbox" className="mt-1 h-5 w-5" checked={draft.active} onChange={(e) => set({ active: e.target.checked })} />
                <span>
                  <span className="block text-base font-medium md:text-sm">{t("On sale")}</span>
                  <span className="block text-sm text-gray-600">{t("Turn off to stop the bot selling it for a while, without deleting it.")}</span>
                </span>
              </label>
            </div>

            <div className="flex gap-2 border-t border-gray-200 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <Button type="submit" disabled={!canSave} className="flex-1">
                {saving ? t("Saving…") : uploading !== null ? t("Wait for the photo…") : product ? t("Save changes") : t("Add product")}
              </Button>
              <Button type="button" variant="secondary" onClick={() => void close()}>
                {t("Cancel")}
              </Button>
            </div>
          </form>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
