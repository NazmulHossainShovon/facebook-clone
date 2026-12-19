// Logo size and position on the 1080x1920 video. Shared by the Reel Maker
// page (for its live preview) and the server (which draws the logo), so what
// the preview shows is what the video gets.

export const VIDEO_W = 1080;
export const VIDEO_H = 1920;

// At size 100% a logo covers about the area of a 200x200 square, whatever its
// shape (at most 320 wide / 200 tall), so wide and tall logos look alike.
const BASE_AREA = 200 * 200;
const BASE_MAX_W = 320;
const BASE_MAX_H = 200;
export const MIN_SCALE = 0.5;
export const MAX_SCALE = 2.5;

// Reels / Shorts draw their own buttons along the top and captions along the
// bottom; the default spot sits just below the top band.
export const TOP_BAND = 150;
export const BOTTOM_BAND = 420;
export const EDGE_MARGIN = 40;

/** Where the logo goes: its centre as a fraction of the video, and a size. */
export interface LogoSettings {
  cx: number;
  cy: number;
  scale: number;
}

/** Exact pixels on the video: top-left corner and width (height follows the logo's shape). */
export interface LogoPlacement {
  x: number;
  y: number;
  width: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function logoSize(aspect: number, scale: number) {
  const base = Math.min(BASE_MAX_W, Math.sqrt(BASE_AREA * aspect), BASE_MAX_H * aspect);
  const width = Math.round(clamp(base * clamp(scale, MIN_SCALE, MAX_SCALE), 20, VIDEO_W - 2 * EDGE_MARGIN));
  return { width, height: Math.round(width / aspect) };
}

export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/** Centre position for a corner, kept clear of the app's top and bottom bands. */
export function cornerCenter(corner: Corner, aspect: number, scale: number): Pick<LogoSettings, 'cx' | 'cy'> {
  const { width, height } = logoSize(aspect, scale);
  const x = corner.endsWith('left') ? EDGE_MARGIN : VIDEO_W - EDGE_MARGIN - width;
  const y = corner.startsWith('top') ? TOP_BAND + 20 : VIDEO_H - BOTTOM_BAND - 20 - height;
  return { cx: (x + width / 2) / VIDEO_W, cy: (y + height / 2) / VIDEO_H };
}

export const defaultLogoSettings = (aspect: number): LogoSettings => ({
  ...cornerCenter('top-right', aspect, 1),
  scale: 1,
});

/** Turns settings into pixels, keeping the whole logo inside the video. */
export function logoPlacement(settings: LogoSettings, aspect: number): LogoPlacement {
  const { width, height } = logoSize(aspect, settings.scale);
  const x = Math.round(clamp(settings.cx * VIDEO_W - width / 2, 0, VIDEO_W - width));
  const y = Math.round(clamp(settings.cy * VIDEO_H - height / 2, 0, VIDEO_H - height));
  return { x, y, width };
}

/** Checks a placement sent by the browser; returns null if it is not usable. */
export function parsePlacement(value: unknown): LogoPlacement | null {
  if (!value || typeof value !== 'object') return null;
  const { x, y, width } = value as Record<string, unknown>;
  if (![x, y, width].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const w = Math.round(clamp(width as number, 20, VIDEO_W));
  return {
    width: w,
    x: Math.round(clamp(x as number, 0, VIDEO_W - w)),
    y: Math.round(clamp(y as number, 0, VIDEO_H - 1)),
  };
}

/** Keeps the logo's centre where the whole logo stays inside the video. */
export function clampSettings(settings: LogoSettings, aspect: number): LogoSettings {
  const scale = clamp(settings.scale, MIN_SCALE, MAX_SCALE);
  const { width, height } = logoSize(aspect, scale);
  const hx = width / 2 / VIDEO_W;
  const hy = height / 2 / VIDEO_H;
  return { scale, cx: clamp(settings.cx, hx, 1 - hx), cy: clamp(settings.cy, hy, 1 - hy) };
}
