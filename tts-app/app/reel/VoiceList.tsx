'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  ImagePlus,
  Loader2,
  Merge,
  Mic,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { charCount } from '@/lib/split';
import { btnGhost, btnPrimary, field, iconBtn } from './styles';

export interface Card {
  id: string;
  text: string;
  prompt: string;
  /** When this image prompt was last copied (ms); unset = not copied yet. */
  copiedAt?: number;
  audio?: { blob: Blob; url: string; duration?: number };
  image?: { file: File; url: string };
  voiceBusy?: boolean;
  voiceError?: string;
}

// A long script makes 100+ voices, so the list shows short rows, a page at a
// time, and only the tapped row opens into the full editor.
const PAGE_SIZE = 20;

type Filter = 'all' | 'noVoice' | 'noImage' | 'failed';
const FILTERS: { value: Filter; label: string; test: (c: Card) => boolean }[] = [
  { value: 'all', label: 'All', test: () => true },
  { value: 'noVoice', label: 'No voice', test: (c) => !c.audio },
  { value: 'noImage', label: 'No image', test: (c) => !c.image },
  { value: 'failed', label: 'Failed', test: (c) => !!c.voiceError },
];

// "১২" and "12" both find voice 12.
const toAsciiDigits = (s: string) => s.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));

const chip = (on: boolean) =>
  `shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium ${
    on ? 'border-indigo-500 bg-indigo-500/20 text-indigo-100' : 'border-slate-700 text-slate-300 hover:bg-slate-800'
  }`;

interface Props {
  cards: Card[];
  copied: string | null;
  onCopyPrompt: (id: string) => void;
  onUpdate: (id: string, patch: Partial<Card>) => void;
  onMakeVoice: (id: string) => void;
  onPickImage: (id: string) => void;
  onMoveImage: (i: number, dir: -1 | 1) => void;
  /** Both return the id of the new card, so it stays open. */
  onSplit: (i: number) => string | undefined;
  onMerge: (i: number) => string;
  onRemove: (i: number) => void;
}

export default function VoiceList(props: Props) {
  const { cards, copied, onCopyPrompt, onUpdate, onMakeVoice, onPickImage, onMoveImage } = props;
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const player = useRef<HTMLAudioElement>(null);
  const top = useRef<HTMLDivElement>(null);
  // Row to bring on screen after the next render (set by Previous / Next).
  const scrollTo = useRef<string | null>(null);
  const [jumps, setJumps] = useState(0);

  useEffect(() => {
    if (!scrollTo.current) return;
    document.getElementById(`voice-${scrollTo.current}`)?.scrollIntoView({ block: 'start' });
    scrollTo.current = null;
  }, [openId, page, jumps]);

  const q = toAsciiDigits(query.trim().toLowerCase());
  const isNumber = /^\d+$/.test(q);
  const test = FILTERS.find((f) => f.value === filter)!.test;
  const all = cards.map((card, i) => ({ card, i }));
  const shown = all.filter(({ card, i }) => {
    if (q && !(isNumber ? i + 1 === Number(q) : toAsciiDigits(card.text.toLowerCase()).includes(q))) return false;
    // The open card stays while she works on it, even once it has its voice.
    return test(card) || card.id === openId;
  });
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const rows = shown.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);

  const goToPage = (p: number, scroll = false) => {
    setPage(p);
    if (scroll) top.current?.scrollIntoView({ block: 'start' });
  };
  // Opens the card before or after the open one, turning the page if needed.
  const openAt = (pos: number) => {
    const target = shown[pos];
    if (!target) return;
    scrollTo.current = target.card.id;
    setPage(Math.floor(pos / PAGE_SIZE));
    setOpenId(target.card.id);
  };
  // Where she stopped copying prompts, and the next one to copy: the first
  // uncopied one after it, or else the first one she skipped.
  const copiedCount = cards.filter((c) => c.prompt && c.copiedAt).length;
  const promptCount = cards.filter((c) => c.prompt).length;
  const last = cards.reduce((best, c, i) => ((c.copiedAt ?? 0) > (cards[best]?.copiedAt ?? 0) ? i : best), -1);
  const waiting = (c: Card) => !!c.prompt && !c.copiedAt;
  const nextAfter = cards.findIndex((c, i) => i > last && waiting(c));
  const next = nextAfter >= 0 ? nextAfter : cards.findIndex(waiting);
  // Shows a voice's row in the full list.
  const showRow = (i: number) => {
    setFilter('all');
    setQuery('');
    setOpenId(null);
    setPage(Math.floor(i / PAGE_SIZE));
    scrollTo.current = cards[i].id;
    setJumps((n) => n + 1);
  };
  const play = (c: Card) => {
    const el = player.current;
    if (!el || !c.audio) return;
    if (playingId === c.id) {
      el.pause();
      setPlayingId(null);
      return;
    }
    el.src = c.audio.url;
    setPlayingId(c.id);
    el.play().catch(() => setPlayingId((id) => (id === c.id ? null : id)));
  };

  const pager = (bottom: boolean) =>
    pages > 1 && (
      <nav aria-label={bottom ? 'Voice pages, bottom' : 'Voice pages'} className="flex items-center gap-1">
        <button
          aria-label="Previous page"
          onClick={() => goToPage(current - 1, bottom)}
          disabled={current === 0}
          className={`${iconBtn} p-2`}
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        <div className="flex-1 flex gap-1.5 overflow-x-auto py-1">
          {Array.from({ length: pages }, (_, p) => {
            const first = shown[p * PAGE_SIZE].i + 1;
            const last = shown[Math.min(shown.length, (p + 1) * PAGE_SIZE) - 1].i + 1;
            return (
              <button
                key={p}
                aria-current={p === current ? 'page' : undefined}
                onClick={() => goToPage(p, bottom)}
                className={chip(p === current)}
              >
                {first === last ? first : `${first}–${last}`}
              </button>
            );
          })}
        </div>
        <button
          aria-label="Next page"
          onClick={() => goToPage(current + 1, bottom)}
          disabled={current === pages - 1}
          className={`${iconBtn} p-2`}
        >
          <ChevronRight className="w-5 h-5" />
        </button>
      </nav>
    );

  return (
    <div ref={top} className="space-y-3 scroll-mt-32">
      <audio ref={player} hidden onEnded={() => setPlayingId(null)} />

      <div className="relative">
        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
        <input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(0);
            setOpenId(null);
          }}
          placeholder="Voice number or words"
          aria-label="Find a voice by number or words"
          className={`${field} px-9 text-base`}
        />
        {query && (
          <button
            aria-label="Clear search"
            onClick={() => setQuery('')}
            className={`${iconBtn} absolute right-1 top-1/2 -translate-y-1/2 p-2`}
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex gap-1.5 overflow-x-auto" role="group" aria-label="Show">
        {FILTERS.map((f) => {
          const count = cards.filter(f.test).length;
          if (f.value === 'failed' && !count && filter !== 'failed') return null;
          return (
            <button
              key={f.value}
              aria-pressed={filter === f.value}
              onClick={() => {
                setFilter(f.value);
                setPage(0);
                setOpenId(null);
              }}
              className={chip(filter === f.value)}
            >
              {f.label} ({count})
            </button>
          );
        })}
      </div>

      {pager(false)}

      {promptCount > 0 && (
        // Stays under the top bar while the list scrolls; the extra top padding
        // hides behind the bar, whose height depends on the screen width.
        <div className="sticky top-[5.5rem] z-10 bg-slate-950 pt-6 pb-2 -mt-3">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2">
            <div className="min-w-0 text-sm">
              <p className="text-emerald-100">
                {copiedCount} of {promptCount} copied
              </p>
              {last >= 0 && (
                <button onClick={() => showRow(last)} className="py-0.5 text-xs text-emerald-300 underline">
                  Last copied: voice {last + 1}
                </button>
              )}
            </div>
            {next >= 0 ? (
              <button
                onClick={() => {
                  showRow(next);
                  onCopyPrompt(cards[next].id);
                }}
                className={`${btnPrimary} shrink-0`}
              >
                <ClipboardCopy className="w-4 h-4" /> Copy prompt {next + 1}
              </button>
            ) : (
              <Check className="w-5 h-5 shrink-0 text-emerald-400" />
            )}
          </div>
        </div>
      )}

      {rows.length === 0 && (
        <p className="py-6 text-center text-sm text-slate-500">
          {q ? 'No voice matches this search.' : 'Nothing left here.'}
        </p>
      )}

      <ol className="space-y-2">
        {rows.map(({ card: c, i }, row) => {
          const open = c.id === openId;
          const pos = current * PAGE_SIZE + row;
          return (
            <li
              key={c.id}
              id={`voice-${c.id}`}
              className={`scroll-mt-48 rounded-xl border ${
                c.copiedAt ? 'border-l-4 border-l-emerald-500 bg-emerald-500/10' : 'bg-slate-900/60'
              } ${open ? 'border-indigo-500/60' : 'border-slate-800'}`}
            >
              <div className="flex items-center gap-1 p-2">
                <button
                  aria-expanded={open}
                  aria-label={`Voice ${i + 1}`}
                  onClick={() => setOpenId(open ? null : c.id)}
                  className="flex flex-1 min-w-0 items-center gap-2 text-left"
                >
                  <span className="w-8 shrink-0 text-center text-sm font-semibold text-indigo-300">{i + 1}</span>
                  <span className="w-9 h-12 shrink-0 rounded-md border border-slate-800 bg-slate-950 overflow-hidden flex items-center justify-center">
                    {c.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={c.image.url} alt="" loading="lazy" className="w-full h-full object-cover" />
                    ) : (
                      <ImagePlus className="w-4 h-4 text-slate-600" />
                    )}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block truncate text-sm text-slate-200">{c.text || 'Empty'}</span>
                    {c.copiedAt && <span className="block text-xs text-emerald-400">✓ Prompt copied</span>}
                    {c.voiceError && <span className="block text-xs text-red-400">Voice failed</span>}
                  </span>
                  <ChevronDown className={`w-4 h-4 shrink-0 text-slate-500 ${open ? 'rotate-180' : ''}`} />
                </button>
                {c.prompt && (
                  <button
                    aria-label={`Copy image prompt ${i + 1}`}
                    onClick={() => onCopyPrompt(c.id)}
                    className={`${iconBtn} p-2.5 ${c.copiedAt ? 'text-emerald-400' : ''}`}
                  >
                    {copied === c.id ? <Check className="w-5 h-5" /> : <ClipboardCopy className="w-5 h-5" />}
                  </button>
                )}
                {c.voiceBusy ? (
                  <span className="p-2.5" role="status" aria-label="Making voice">
                    <Loader2 className="w-5 h-5 animate-spin text-indigo-300" />
                  </span>
                ) : c.audio ? (
                  <button
                    aria-label={playingId === c.id ? `Stop voice ${i + 1}` : `Play voice ${i + 1}`}
                    onClick={() => play(c)}
                    className={`${iconBtn} p-2.5 text-emerald-400`}
                  >
                    {playingId === c.id ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5" />}
                  </button>
                ) : (
                  <button
                    aria-label={`Make voice ${i + 1}`}
                    onClick={() => onMakeVoice(c.id)}
                    disabled={!c.text.trim()}
                    className={`${iconBtn} p-2.5`}
                  >
                    <Mic className="w-5 h-5" />
                  </button>
                )}
              </div>

              {open && (
                <div className="space-y-2 border-t border-slate-800 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-500">{charCount(c.text)} chars</span>
                    <div className="flex items-center gap-0.5">
                      <button
                        title="Split in two"
                        onClick={() => setOpenId(props.onSplit(i) ?? c.id)}
                        className={`${iconBtn} p-2`}
                      >
                        <Scissors className="w-4 h-4" />
                      </button>
                      <button
                        title="Merge with next"
                        onClick={() => setOpenId(props.onMerge(i))}
                        disabled={i === cards.length - 1}
                        className={`${iconBtn} p-2`}
                      >
                        <Merge className="w-4 h-4" />
                      </button>
                      <button title="Delete" onClick={() => props.onRemove(i)} className={`${iconBtn} p-2`}>
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <textarea
                    aria-label="Voice text"
                    value={c.text}
                    onChange={(e) => onUpdate(c.id, { text: e.target.value })}
                    rows={4}
                    className={`${field} resize-y`}
                  />

                  <div className="flex gap-2 items-start">
                    <textarea
                      value={c.prompt}
                      onChange={(e) => onUpdate(c.id, { prompt: e.target.value, copiedAt: undefined })}
                      rows={2}
                      placeholder="Image prompt"
                      className={`${field} resize-y text-xs text-slate-300`}
                    />
                    <button
                      title="Copy prompt"
                      onClick={() => onCopyPrompt(c.id)}
                      disabled={!c.prompt}
                      className={`${iconBtn} mt-1`}
                    >
                      {copied === c.id ? (
                        <Check className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <ClipboardCopy className="w-4 h-4" />
                      )}
                    </button>
                  </div>

                  {c.copiedAt && (
                    <button
                      onClick={() => onUpdate(c.id, { copiedAt: undefined })}
                      className="text-xs text-slate-400 underline"
                    >
                      Mark prompt as not copied
                    </button>
                  )}

                  <div className="flex gap-3 items-center">
                    <div className="flex flex-col items-center gap-1">
                      <button
                        onClick={() => onPickImage(c.id)}
                        className="w-16 h-28 rounded-lg border border-dashed border-slate-700 overflow-hidden flex items-center justify-center bg-slate-950 shrink-0"
                        title="Choose image"
                      >
                        {c.image ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={c.image.url} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <ImagePlus className="w-5 h-5 text-slate-600" />
                        )}
                      </button>
                      <div className="flex">
                        <button title="Move image up" onClick={() => onMoveImage(i, -1)} disabled={i === 0} className={iconBtn}>
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          title="Move image down"
                          onClick={() => onMoveImage(i, 1)}
                          disabled={i === cards.length - 1}
                          className={iconBtn}
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="flex-1 min-w-0 space-y-2">
                      {c.audio && <audio src={c.audio.url} controls className="w-full h-10" />}
                      <button
                        onClick={() => onMakeVoice(c.id)}
                        disabled={c.voiceBusy || !c.text.trim()}
                        className={c.audio ? btnGhost : btnPrimary}
                      >
                        {c.voiceBusy ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : c.audio ? (
                          <RotateCcw className="w-4 h-4" />
                        ) : (
                          <Mic className="w-4 h-4" />
                        )}
                        {c.audio ? 'Redo voice' : 'Make voice'}
                      </button>
                      {c.voiceError && <p className="text-xs text-red-400 break-words">{c.voiceError}</p>}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button onClick={() => openAt(pos - 1)} disabled={pos === 0} className={btnGhost}>
                      <ChevronLeft className="w-4 h-4" /> Previous
                    </button>
                    <button onClick={() => openAt(pos + 1)} disabled={pos === shown.length - 1} className={btnGhost}>
                      Next <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {rows.length > 8 && pager(true)}
    </div>
  );
}
