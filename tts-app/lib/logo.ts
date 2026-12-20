// Video frame size and logo size/position. Shared by the Reel Maker page (for
// its live preview) and the server (which draws the frames and the logo), so
// what the preview shows is what the video gets.

/** Vertical = Reels / Shorts (1080x1920). Landscape = YouTube-style (1920x1080). */
export type Orientation = 'vertical' | 'landscape';
export const ORIENTATIONS: Orientation[] = ['vertical', 'landscape'];
export const isOrientation = (v: unknown): v is Orientation => v === 'vertical' || v === 'landscape';

export function frameSize(o: Orientation = 'vertical') {
  return o === 'landscape' ? { w: 1920, h: 1080 } : { w: 1080, h: 1920 };
}

// At size 100% a logo covers about the area of a 200x200 square, whatever its
// shape (at most 320 wide / 200 tall), so wide and tall logos look alike.
const BASE_AREA = 200 * 200;
const BASE_MAX_W = 320;
const BASE_MAX_H = 200;
export const MIN_SCALE = 0.5;
export const MAX_SCALE = 2.5;

// Players draw their own things over the video: Reels / Shorts put buttons
// along the top and captions along the bottom; a landscape player puts the
// title on top and the controls at the bottom. The default spot sits just
// below the top band.
export function bands(o: Orientation = 'vertical') {
  return o === 'landscape'
    ? { top: 90, bottom: 150, topLabel: 'title', bottomLabel: 'player controls' }
    : { top: 150, bottom: 420, topLabel: 'app buttons', bottomLabel: 'captions' };
}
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

export function logoSize(aspect: number, scale: number, o: Orientation = 'vertical') {
  const { w: W, h: H } = frameSize(o);
  const base = Math.min(BASE_MAX_W, Math.sqrt(BASE_AREA * aspect), BASE_MAX_H * aspect);
  // Never wider or taller than the frame (less a margin on each side).
  const maxW = Math.min(W - 2 * EDGE_MARGIN, (H - 2 * EDGE_MARGIN) * aspect);
  const width = Math.round(clamp(base * clamp(scale, MIN_SCALE, MAX_SCALE), 20, maxW));
  return { width, height: Math.round(width / aspect) };
}

export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/** Centre position for a corner, kept clear of the app's top and bottom bands. */
export function cornerCenter(
  corner: Corner,
  aspect: number,
  scale: number,
  o: Orientation = 'vertical',
): Pick<LogoSettings, 'cx' | 'cy'> {
  const { w: W, h: H } = frameSize(o);
  const band = bands(o);
  const { width, height } = logoSize(aspect, scale, o);
  const x = corner.endsWith('left') ? EDGE_MARGIN : W - EDGE_MARGIN - width;
  const y = corner.startsWith('top') ? band.top + 20 : H - band.bottom - 20 - height;
  return { cx: (x + width / 2) / W, cy: (y + height / 2) / H };
}

export const defaultLogoSettings = (aspect: number, o: Orientation = 'vertical'): LogoSettings => ({
  ...cornerCenter('top-right', aspect, 1, o),
  scale: 1,
});

/** Turns settings into pixels, keeping the whole logo inside the video. */
export function logoPlacement(settings: LogoSettings, aspect: number, o: Orientation = 'vertical'): LogoPlacement {
  const { w: W, h: H } = frameSize(o);
  const { width, height } = logoSize(aspect, settings.scale, o);
  const x = Math.round(clamp(settings.cx * W - width / 2, 0, W - width));
  const y = Math.round(clamp(settings.cy * H - height / 2, 0, H - height));
  return { x, y, width };
}

/** Checks a placement sent by the browser; returns null if it is not usable. */
export function parsePlacement(value: unknown, o: Orientation = 'vertical'): LogoPlacement | null {
  if (!value || typeof value !== 'object') return null;
  const { w: W, h: H } = frameSize(o);
  const { x, y, width } = value as Record<string, unknown>;
  if (![x, y, width].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const w = Math.round(clamp(width as number, 20, W));
  return {
    width: w,
    x: Math.round(clamp(x as number, 0, W - w)),
    y: Math.round(clamp(y as number, 0, H - 1)),
  };
}

/** Keeps the logo's centre where the whole logo stays inside the video. */
export function clampSettings(settings: LogoSettings, aspect: number, o: Orientation = 'vertical'): LogoSettings {
  const { w: W, h: H } = frameSize(o);
  const scale = clamp(settings.scale, MIN_SCALE, MAX_SCALE);
  const { width, height } = logoSize(aspect, scale, o);
  const hx = width / 2 / W;
  const hy = height / 2 / H;
  return { scale, cx: clamp(settings.cx, hx, 1 - hx), cy: clamp(settings.cy, hy, 1 - hy) };
}
