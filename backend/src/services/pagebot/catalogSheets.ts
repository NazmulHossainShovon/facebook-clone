import sharp, { OverlayOptions } from "sharp";
import { IPagebotProduct } from "../../models/pagebotProductModel";

/**
 * Catalog "contact sheets": small product photos combined into a few grid images, each photo
 * labelled with its product id (P1, P2…). Sending a few grids instead of one image per product
 * lets the AI compare a customer's photo with many more products (54 photos instead of 10) at
 * about the same cost.
 */

const TILE = 320; // photo size in the grid, in pixels
const LABEL_HEIGHT = 44;
const COLUMNS = 3;
const ROWS = 3;
export const PHOTOS_PER_SHEET = COLUMNS * ROWS;
export const MAX_SHEETS = 6;
/** A product can have several photos (hanger, model, Reel frame); at most this many are used. */
export const MAX_PHOTOS_PER_PRODUCT = 3;
const MAX_PRODUCT_IMAGE_BYTES = 2 * 1024 * 1024;

export type MediaFetcher = (
  url: string,
  maxBytes?: number
) => Promise<{ mimeType: string; base64: string } | null>;

export type CatalogSheets = {
  sheets: { mimeType: string; base64: string }[];
  /** Products with at least one photo in the sheets. */
  shownProducts: number;
  /** Products that have photos but did not fit. */
  leftOutProducts: number;
};

/** Largest product photo (in pixels) we decode; bigger ones are skipped instead of filling the memory. */
export const MAX_INPUT_PIXELS = 40_000_000;
/** Product photos turned into tiles at the same time (each one is a download plus a decode). */
const TILES_AT_ONCE = 4;

/** Like Promise.all over `items`, but at most `limit` run at the same time. Keeps the order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// Small tiles are cached (about 20 KB each), not the full downloads
const tileCache = new Map<string, Buffer | null>();
const TILE_CACHE_MAX = 300;

async function tile(url: string, fetchMedia: MediaFetcher): Promise<Buffer | null> {
  if (tileCache.has(url)) return tileCache.get(url) ?? null;
  let result: Buffer | null = null;
  const media = await fetchMedia(url, MAX_PRODUCT_IMAGE_BYTES);
  if (media?.mimeType.startsWith("image/")) {
    try {
      // A small file can still be a huge picture (a 2 MB PNG can be 200+ megapixels): refuse those
      result = await sharp(Buffer.from(media.base64, "base64"), { limitInputPixels: MAX_INPUT_PIXELS })
        .rotate() // respect the phone's orientation flag
        .resize(TILE, TILE, { fit: "contain", background: "#ffffff" })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 85 })
        .toBuffer();
    } catch {
      result = null; // not a readable image
    }
  }
  if (tileCache.size >= TILE_CACHE_MAX) {
    const first = tileCache.keys().next().value;
    if (first !== undefined) tileCache.delete(first);
  }
  tileCache.set(url, result);
  return result;
}

function label(text: string): Buffer {
  return Buffer.from(
    `<svg width="${TILE}" height="${LABEL_HEIGHT}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="100%" height="100%" fill="#111111"/>` +
      `<text x="50%" y="32" font-family="DejaVu Sans, Arial, sans-serif" font-size="28" font-weight="bold" fill="#ffffff" text-anchor="middle">${text}</text>` +
      `</svg>`
  );
}

/**
 * Picks the photos to show: in-stock products first, newest first. Every product gets its first
 * photo before any product gets a second one, so extra photos never push a product out.
 */
export function pickPhotos(
  products: IPagebotProduct[],
  maxPhotos = PHOTOS_PER_SHEET * MAX_SHEETS
): { productIndex: number; url: string }[] {
  const order = products
    .map((p, index) => ({ p, index }))
    .filter(({ p }) => p.imageUrls?.length)
    .sort((a, b) => {
      const stock = Number(b.p.stock > 0) - Number(a.p.stock > 0);
      if (stock) return stock;
      return new Date(b.p.createdAt || 0).getTime() - new Date(a.p.createdAt || 0).getTime();
    });
  const counts = new Map<number, number>();
  let total = 0;
  for (let round = 0; round < MAX_PHOTOS_PER_PRODUCT && total < maxPhotos; round++) {
    for (const { p, index } of order) {
      if (total >= maxPhotos) break;
      if (p.imageUrls.length > round) {
        counts.set(index, round + 1);
        total++;
      }
    }
  }
  // Keep a product's photos next to each other in the grid
  const picked: { productIndex: number; url: string }[] = [];
  for (const { p, index } of order) {
    for (let i = 0; i < (counts.get(index) ?? 0); i++) picked.push({ productIndex: index, url: p.imageUrls[i] });
  }
  return picked;
}

export async function buildCatalogSheets(
  products: IPagebotProduct[],
  fetchMedia: MediaFetcher
): Promise<CatalogSheets> {
  const picked = pickPhotos(products);
  const tiles = await mapLimit(picked, TILES_AT_ONCE, (p) => tile(p.url, fetchMedia));
  const ready = picked
    .map((p, i) => ({ ...p, tile: tiles[i] }))
    .filter((p): p is { productIndex: number; url: string; tile: Buffer } => Boolean(p.tile));

  const sheets: CatalogSheets["sheets"] = [];
  for (let start = 0; start < ready.length; start += PHOTOS_PER_SHEET) {
    const chunk = ready.slice(start, start + PHOTOS_PER_SHEET);
    const rows = Math.ceil(chunk.length / COLUMNS);
    const cellHeight = TILE + LABEL_HEIGHT;
    const composites: OverlayOptions[] = [];
    chunk.forEach((item, i) => {
      const left = (i % COLUMNS) * TILE;
      const top = Math.floor(i / COLUMNS) * cellHeight;
      composites.push({ input: item.tile, left, top });
      composites.push({ input: label(`P${item.productIndex + 1}`), left, top: top + TILE });
    });
    const sheet = await sharp({
      create: { width: COLUMNS * TILE, height: rows * cellHeight, channels: 3, background: "#ffffff" },
    })
      .composite(composites)
      .jpeg({ quality: 80 })
      .toBuffer();
    sheets.push({ mimeType: "image/jpeg", base64: sheet.toString("base64") });
  }

  const shown = new Set(ready.map((p) => p.productIndex));
  const withPhotos = products.filter((p) => p.imageUrls?.length).length;
  return { sheets, shownProducts: shown.size, leftOutProducts: withPhotos - shown.size };
}

/** For tests. */
export function clearTileCache() {
  tileCache.clear();
}
