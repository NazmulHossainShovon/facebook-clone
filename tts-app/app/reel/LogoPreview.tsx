'use client';

import { useRef } from 'react';
import {
  bands,
  frameSize,
  MAX_SCALE,
  MIN_SCALE,
  clampSettings,
  cornerCenter,
  logoPlacement,
  type Corner,
  type LogoSettings,
  type Orientation,
} from '@/lib/logo';

interface Props {
  logo: string;
  aspect: number;
  settings: LogoSettings;
  orientation: Orientation;
  onChange: (next: LogoSettings) => void;
  /** First card's image, so the preview looks like her video. */
  background?: string;
  disabled?: boolean;
}

const CORNERS: { corner: Corner; label: string }[] = [
  { corner: 'top-left', label: '↖' },
  { corner: 'top-right', label: '↗' },
  { corner: 'bottom-left', label: '↙' },
  { corner: 'bottom-right', label: '↘' },
];

// A small copy of the video frame (9:16 or 16:9). The logo is placed with the same
// maths the server uses (lib/logo.ts), so this is exactly where it will be.
export default function LogoPreview({ logo, aspect, settings, orientation, onChange, background, disabled }: Props) {
  const { w: VIDEO_W, h: VIDEO_H } = frameSize(orientation);
  const band = bands(orientation);
  const landscape = orientation === 'landscape';
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const place = logoPlacement(settings, aspect, orientation);
  const pct = (n: number, of: number) => `${(n / of) * 100}%`;

  const onPointerDown = (e: React.PointerEvent) => {
    if (disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, cx: settings.cx, cy: settings.cy };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const start = drag.current;
    const box = frame.current?.getBoundingClientRect();
    if (!start || !box) return;
    onChange(
      clampSettings(
        {
          ...settings,
          cx: start.cx + (e.clientX - start.x) / box.width,
          cy: start.cy + (e.clientY - start.y) / box.height,
        },
        aspect,
        orientation,
      ),
    );
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  return (
    <div className={landscape ? 'space-y-3' : 'flex gap-4 items-start'}>
      <div
        ref={frame}
        className={`relative shrink-0 rounded-lg ${landscape ? 'w-full max-w-sm aspect-[16/9]' : 'w-40 aspect-[9/16]'} overflow-hidden border border-slate-700 bg-gradient-to-b from-sky-700 to-emerald-600 bg-cover bg-center select-none`}
        style={background ? { backgroundImage: `url(${background})` } : undefined}
      >
        {!background && (
          <span className="absolute inset-0 flex items-center justify-center text-xs text-white/70">Your video</span>
        )}
        {/* Where the player draws its own buttons, title, captions or controls. */}
        <div
          className="absolute inset-x-0 top-0 bg-black/30 border-b border-dashed border-white/40 text-[9px] text-white/70 px-1"
          style={{ height: pct(band.top, VIDEO_H) }}
        >
          {band.topLabel}
        </div>
        <div
          className="absolute inset-x-0 bottom-0 bg-black/30 border-t border-dashed border-white/40 text-[9px] text-white/70 px-1 flex items-end"
          style={{ height: pct(band.bottom, VIDEO_H) }}
        >
          {band.bottomLabel}
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element -- local data URL preview */}
        <img
          src={logo}
          alt="Your logo"
          draggable={false}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          className={`absolute touch-none ${disabled ? '' : 'cursor-move outline outline-1 outline-dashed outline-white/70'}`}
          style={{ left: pct(place.x, VIDEO_W), top: pct(place.y, VIDEO_H), width: pct(place.width, VIDEO_W) }}
        />
      </div>

      <div className="flex-1 min-w-0 space-y-3">
        <p className="text-xs text-slate-400">Drag the logo in the preview to move it.</p>
        <label className="block space-y-1">
          <span className="text-xs text-slate-400">Size ({Math.round(settings.scale * 100)}%)</span>
          <input
            type="range"
            min={MIN_SCALE}
            max={MAX_SCALE}
            step={0.05}
            value={settings.scale}
            disabled={disabled}
            onChange={(e) => onChange(clampSettings({ ...settings, scale: Number(e.target.value) }, aspect, orientation))}
            className="w-full"
          />
        </label>
        <div className="space-y-1">
          <span className="text-xs text-slate-400">Corner</span>
          <div className="grid grid-cols-2 gap-1 w-24">
            {CORNERS.map(({ corner, label }) => (
              <button
                key={corner}
                type="button"
                disabled={disabled}
                onClick={() => onChange({ ...settings, ...cornerCenter(corner, aspect, settings.scale, orientation) })}
                className="h-9 rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                aria-label={`Move logo to ${corner.replace('-', ' ')}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
