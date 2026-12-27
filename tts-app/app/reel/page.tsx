'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { upload } from '@vercel/blob/client';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ClipboardCopy,
  Film,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  Merge,
  Mic,
  RotateCcw,
  Scissors,
  Settings2,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import { splitParagraphs, splitScript, charCount } from '@/lib/split';
import {
  buildInstruction,
  buildThumbnailInstruction,
  DEFAULT_STYLE,
  isThumbnail,
  OLD_DEFAULT_STYLES,
  parseNumberedList,
  parseThumbnailAnswer,
  THUMBNAIL_KINDS,
  thumbnailPrompt,
  withStyle,
  youtubeDescription,
  type Thumbnail,
} from '@/lib/prompts';
import {
  clampSettings,
  defaultLogoSettings,
  isOrientation,
  logoPlacement,
  type LogoSettings,
  type Orientation,
} from '@/lib/logo';
import LogoPreview from './LogoPreview';
import SignOutButton from '../SignOutButton';

const STORAGE_KEY = 'reel-maker-v1';
// The channel logo is kept on the phone (as a small PNG) so it is picked once.
const LOGO_KEY = 'reel-maker-logo';
const LOGO_SETTINGS_KEY = 'reel-maker-logo-settings';
// The logo spot is kept separately for each video shape (vertical keeps the old key).
const logoSettingsKey = (o: Orientation) => (o === 'vertical' ? LOGO_SETTINGS_KEY : `${LOGO_SETTINGS_KEY}-${o}`);
const ORIENTATION_CHOICES: { value: Orientation; label: string; hint: string }[] = [
  { value: 'vertical', label: 'Vertical', hint: '9:16 · Reels, Shorts, TikTok' },
  { value: 'landscape', label: 'Landscape', hint: '16:9 · YouTube, Facebook video' },
];
// File types instead of "image/*": on many Android phones this opens the Files
// app (no 100-image limit, opens on Downloads) instead of the photo picker.
// Size of the video built on the phone (see buildVideo).
const REEL_RESOLUTION = 720;
// Clock for the "min left" estimate (outside the component: only used in handlers).
const now = () => performance.now();
const IMAGE_TYPES = '.png,.jpg,.jpeg,.webp';

const LOGO_MAX_SIDE = 512;

// Shrinks a picked logo to at most LOGO_MAX_SIDE px and returns it as a PNG
// data URL (PNG keeps a transparent background).
async function logoToDataUrl(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, LOGO_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}

interface Card {
  id: string;
  text: string;
  prompt: string;
  audio?: { blob: Blob; url: string; duration?: number };
  image?: { file: File; url: string };
  voiceBusy?: boolean;
  voiceError?: string;
}

interface VideoResult {
  url: string;
  downloadUrl: string;
  fileName: string;
  seconds: number;
  local: boolean; // true when the video is held in phone memory, not online
  orientation: Orientation;
}

const newId = () => Math.random().toString(36).slice(2, 10);

function base64ToBlob(b64: string, type: string) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

function extOf(name: string, fallback: string) {
  const m = name.toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return m ? m[1] : fallback;
}

const btn =
  'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors disabled:opacity-40 disabled:pointer-events-none';
const btnPrimary = `${btn} bg-indigo-600 hover:bg-indigo-500 text-white`;
const btnGhost = `${btn} border border-slate-700 text-slate-200 hover:bg-slate-800`;
const iconBtn =
  'inline-flex items-center justify-center rounded-md p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-30 disabled:pointer-events-none';
const field =
  'w-full bg-slate-950/80 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500';

export default function ReelMaker() {
  const [script, setScript] = useState('');
  const [cards, setCards] = useState<Card[]>([]);
  const [style, setStyle] = useState(DEFAULT_STYLE);
  // Kept as typed text so the box can be cleared while editing; clamped on use.
  const [showSettings, setShowSettings] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const [promptsBusy, setPromptsBusy] = useState(false);
  const [manualPrompts, setManualPrompts] = useState(false);
  const [pasted, setPasted] = useState('');
  const [thumbnail, setThumbnail] = useState<Thumbnail | null>(null);
  const [thumbBusy, setThumbBusy] = useState(false);
  const [manualThumb, setManualThumb] = useState(false);
  const [pastedThumb, setPastedThumb] = useState('');
  const [voicesBusy, setVoicesBusy] = useState(false);
  const [buildStatus, setBuildStatus] = useState('');
  const [video, setVideoState] = useState<VideoResult | null>(null);
  // Free the phone memory held by a previous video when it is replaced.
  const setVideo = (next: VideoResult | null) =>
    setVideoState((prev) => {
      if (prev?.local && prev.url !== next?.url) URL.revokeObjectURL(prev.url);
      return next;
    });
  const [error, setError] = useState<string | null>(null);
  // Shown next to the button too: the main error line is at the bottom of a
  // long page.
  const [promptsError, setPromptsError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const cardsRef = useRef(cards);
  useEffect(() => {
    cardsRef.current = cards;
  }, [cards]);
  const imageInput = useRef<HTMLInputElement>(null);
  const singleImageInput = useRef<HTMLInputElement>(null);
  const singleImageTarget = useRef<string | null>(null);
  const logoInput = useRef<HTMLInputElement>(null);
  const [logo, setLogo] = useState<string | null>(null);
  // Width / height of the logo image, and where she placed it.
  const [logoAspect, setLogoAspect] = useState<number | null>(null);
  const [logoSettingsByShape, setLogoSettingsByShape] = useState<Partial<Record<Orientation, LogoSettings>>>({});
  const [orientation, setOrientation] = useState<Orientation>('vertical');

  // Restore text work (script, voices' text, prompts) after a refresh.
  // Audio and images live only in memory.
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (saved) {
        // Restoring from localStorage can only happen after hydration.
        /* eslint-disable react-hooks/set-state-in-effect */
        setScript(saved.script ?? '');
        setStyle(!saved.style || OLD_DEFAULT_STYLES.includes(saved.style) ? DEFAULT_STYLE : saved.style);
        setCards((saved.cards ?? []).map((c: Pick<Card, 'text' | 'prompt'>) => ({ id: newId(), text: c.text, prompt: c.prompt })));
        if (isOrientation(saved.orientation)) setOrientation(saved.orientation);
        if (isThumbnail(saved.thumbnail)) setThumbnail(saved.thumbnail);
        /* eslint-enable react-hooks/set-state-in-effect */
      }
      setLogo(localStorage.getItem(LOGO_KEY));
      const byShape: Partial<Record<Orientation, LogoSettings>> = {};
      for (const o of ['vertical', 'landscape'] as Orientation[]) {
        const savedLogo = JSON.parse(localStorage.getItem(logoSettingsKey(o)) || 'null');
        if (savedLogo && [savedLogo.cx, savedLogo.cy, savedLogo.scale].every(Number.isFinite)) byShape[o] = savedLogo;
      }
      setLogoSettingsByShape(byShape);
    } catch {
      /* ignore broken saved state */
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        script,
        style,
        orientation,
        cards: cards.map(({ text, prompt }) => ({ text, prompt })),
        thumbnail,
      }),
    );
  }, [loaded, script, style, orientation, cards, thumbnail]);

  // Learn the logo's shape whenever it changes (also after a refresh).
  useEffect(() => {
    if (!logo) return;
    const img = new Image();
    img.onload = () => setLogoAspect(img.naturalWidth / img.naturalHeight || 1);
    img.src = logo;
  }, [logo]);

  // Start in the top-right corner the first time; keep her choice after that.
  const logoSettings = logoSettingsByShape[orientation];
  const activeLogoSettings =
    logoAspect &&
    (logoSettings
      ? clampSettings(logoSettings, logoAspect, orientation)
      : defaultLogoSettings(logoAspect, orientation));
  const changeLogoSettings = (next: LogoSettings) => {
    setLogoSettingsByShape((m) => ({ ...m, [orientation]: next }));
    localStorage.setItem(logoSettingsKey(orientation), JSON.stringify(next));
  };

  // Warn before leaving if voices or images would be lost.
  const hasMedia = cards.some((c) => c.audio || c.image);
  useEffect(() => {
    if (!hasMedia) return;
    const onLeave = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [hasMedia]);

  const update = (id: string, patch: Partial<Card>) =>
    setCards((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  const flash = (key: string) => {
    setCopied(key);
    setTimeout(() => setCopied((k) => (k === key ? null : k)), 1500);
  };
  const copy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // navigator.clipboard only exists on https or localhost. On a phone
      // testing the dev server over Wi-Fi (plain http), fall back to the
      // older copy command.
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      if (!ok) {
        setError('Could not copy. Long-press the text to copy it instead.');
        return;
      }
    }
    flash(key);
  };

  // ---------- 1. Split ----------
  const split = () => {
    if (cards.length && !confirm('Replace the current voices with a fresh split?')) return;
    setCards(splitParagraphs(script).map((text) => ({ id: newId(), text, prompt: '' })));
    setVideo(null);
    setManualPrompts(false);
    setThumbnail(null);
    setManualThumb(false);
  };

  const mergeWithNext = (i: number) =>
    setCards((cs) => {
      if (i >= cs.length - 1) return cs;
      const [a, b] = [cs[i], cs[i + 1]];
      const merged: Card = {
        id: newId(),
        text: `${a.text} ${b.text}`.trim(),
        prompt: a.prompt || b.prompt,
        image: a.image ?? b.image,
      };
      return [...cs.slice(0, i), merged, ...cs.slice(i + 2)];
    });

  const splitCard = (i: number) =>
    setCards((cs) => {
      const pieces = splitScript(cs[i].text, Math.max(10, Math.ceil(charCount(cs[i].text) / 2) + 5));
      if (pieces.length < 2) return cs;
      const first: Card = { id: newId(), text: pieces[0], prompt: cs[i].prompt, image: cs[i].image };
      const second: Card = { id: newId(), text: pieces.slice(1).join(' '), prompt: '' };
      return [...cs.slice(0, i), first, second, ...cs.slice(i + 1)];
    });

  const removeCard = (i: number) => setCards((cs) => cs.filter((_, j) => j !== i));

  // Moves only the image, so voices stay in script order.
  const moveImage = (i: number, dir: -1 | 1) =>
    setCards((cs) => {
      const j = i + dir;
      if (j < 0 || j >= cs.length) return cs;
      const next = [...cs];
      [next[i], next[j]] = [{ ...cs[i], image: cs[j].image }, { ...cs[j], image: cs[i].image }];
      return next;
    });

  // ---------- 2. Image prompts ----------
  const writePrompts = async () => {
    setPromptsBusy(true);
    setError(null);
    setPromptsError(null);
    try {
      const res = await fetch('/api/image-prompts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parts: cards.map((c) => c.text), style, orientation }),
      });
      // A server timeout returns a plain-text page, not JSON.
      const data = await res.json().catch(() => ({}));
      if (res.status === 501 && data.error?.code === 'NO_KEY') {
        setManualPrompts(true);
        return;
      }
      if (!res.ok) throw new Error(data.error?.message ?? `Could not write prompts (${res.status}); try again`);
      const prompts: string[] = data.prompts;
      setCards((cs) => cs.map((c, i) => ({ ...c, prompt: prompts[i] || c.prompt })));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      setPromptsError(message);
    } finally {
      setPromptsBusy(false);
    }
  };

  const applyPasted = () => {
    const list = parseNumberedList(pasted, cards.length).map((p) => withStyle(p, style, orientation));
    setCards((cs) => cs.map((c, i) => ({ ...c, prompt: list[i] || c.prompt })));
    setPasted('');
    setManualPrompts(false);
  };

  // ---------- Thumbnail ----------
  // One thumbnail chosen by the AI; "Try again" asks for a different one.
  const writeThumbnail = async () => {
    setThumbBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/thumbnail-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parts: cards.map((c) => c.text), orientation, previous: thumbnail }),
      });
      const data = await res.json();
      if (res.status === 501 && data.error?.code === 'NO_KEY') {
        setManualThumb(true);
        return;
      }
      if (!res.ok) throw new Error(data.error?.message ?? 'Could not write the thumbnail prompt');
      setThumbnail(data.thumbnail);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setThumbBusy(false);
    }
  };

  const applyPastedThumb = () => {
    const t = parseThumbnailAnswer(pastedThumb);
    if (!t) {
      setError('Could not read that answer. It needs TEXT: and SCENE: lines.');
      return;
    }
    setThumbnail(t);
    setPastedThumb('');
    setManualThumb(false);
  };

  const allPrompts = cards.map((c, i) => `${i + 1}. ${c.prompt}`).join('\n\n');

  // ---------- 3. Voices ----------
  const makeVoice = async (id: string) => {
    const card = cardsRef.current.find((c) => c.id === id);
    if (!card) return;
    update(id, { voiceBusy: true, voiceError: undefined });
    try {
      const res = await fetch('/api/synthesize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // The narrator voice is fixed on the server (lib/voice.ts).
        body: JSON.stringify({ audioConfig: { audioEncoding: 'LINEAR16' }, input: { text: card.text } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message ?? 'Voice failed');
      const blob = base64ToBlob(data.mp3Content, 'audio/mpeg');
      const old = cardsRef.current.find((c) => c.id === id)?.audio;
      if (old) URL.revokeObjectURL(old.url);
      update(id, { audio: { blob, url: URL.createObjectURL(blob) }, voiceBusy: false });
    } catch (e) {
      update(id, { voiceBusy: false, voiceError: e instanceof Error ? e.message : String(e) });
    }
  };

  const makeAllVoices = async () => {
    setVoicesBusy(true);
    const todo = cardsRef.current.filter((c) => !c.audio).map((c) => c.id);
    // Two at a time: quicker, but gentle on the TTS quota.
    const worker = async () => {
      for (let id = todo.shift(); id; id = todo.shift()) await makeVoice(id);
    };
    await Promise.all([worker(), worker()]);
    setVoicesBusy(false);
  };

  // ---------- 4. Images ----------
  const pickAllImages = (files: FileList | null) => {
    if (!files?.length) return;
    // Oldest download first, so Flow images line up with voice 1, 2, 3…
    const sorted = [...files].sort(
      (a, b) => a.lastModified - b.lastModified || a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
    // Phone photo pickers stop at 100 images. So if some cards already have an
    // image, this pick fills only the empty cards (pick 1–100, then the rest).
    // When every card has an image, a new pick replaces them all from card 1.
    setCards((cs) => {
      const fillEmpty = cs.some((c) => c.image) && cs.some((c) => !c.image);
      let next = 0;
      return cs.map((c) => {
        if (fillEmpty && c.image) return c;
        const file = sorted[next++];
        if (!file) return c;
        if (c.image) URL.revokeObjectURL(c.image.url);
        return { ...c, image: { file, url: URL.createObjectURL(file) } };
      });
    });
  };

  const clearImages = () => {
    setCards((cs) =>
      cs.map((c) => {
        if (!c.image) return c;
        URL.revokeObjectURL(c.image.url);
        return { ...c, image: undefined };
      }),
    );
  };

  const pickOneImage = (files: FileList | null) => {
    const id = singleImageTarget.current;
    const file = files?.[0];
    if (!id || !file) return;
    const old = cardsRef.current.find((c) => c.id === id)?.image;
    if (old) URL.revokeObjectURL(old.url);
    update(id, { image: { file, url: URL.createObjectURL(file) } });
  };

  // ---------- 5. Build ----------
  const ready = cards.length > 0 && cards.every((c) => c.audio && c.image);
  const voiceCount = cards.filter((c) => c.audio).length;
  const imageCount = cards.filter((c) => c.image).length;

  const pickLogo = async (file: File | undefined) => {
    if (!file) return;
    try {
      const dataUrl = await logoToDataUrl(file);
      setLogo(dataUrl);
      try {
        localStorage.setItem(LOGO_KEY, dataUrl);
      } catch {
        // Phone storage full: the logo still works until the page is closed.
      }
    } catch {
      setError('Could not read that image. Try a PNG or JPG file.');
    }
  };

  const removeLogo = () => {
    setLogo(null);
    setLogoAspect(null);
    localStorage.removeItem(LOGO_KEY);
  };

  // Builds the video on the phone itself (lib/phone-video.ts): no uploads, so
  // no Vercel Blob limits. Always animated (slow zoom/pan, fades) at 720p:
  // on her phone (Oppo A16e) 1080p would take about twice as long. Phones
  // whose browser cannot make videos fall back to the (still) server build below.
  const buildVideo = async () => {
    setError(null);
    setVideo(null);
    const name = `reel-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.mp4`;
    // Keep the screen on while building: a sleeping phone pauses the page.
    let wakeLock: WakeLockSentinel | undefined;
    try {
      wakeLock = await navigator.wakeLock?.request('screen');
    } catch {
      // Not allowed or not supported: the build still runs.
    }
    try {
      setBuildStatus('Getting ready… keep this screen open');
      const started = now();
      const { buildVideoOnPhone, checkPhoneSupport } = await import('@/lib/phone-video');
      const support = await checkPhoneSupport(orientation, REEL_RESOLUTION);
      if (!support.webCodecs || !support.video) {
        await buildOnServer(name);
        return;
      }
      const logoBody =
        logo && logoAspect && activeLogoSettings
          ? { image: await (await fetch(logo)).blob(), ...logoPlacement(activeLogoSettings, logoAspect, orientation) }
          : undefined;
      const result = await buildVideoOnPhone(
        cards.map((c) => ({ image: c.image!.file, audio: c.audio!.blob })),
        {
          orientation,
          logo: logoBody,
          animate: true,
          resolution: REEL_RESOLUTION,
          onProgress: (n, total) => {
            // Time left from the speed so far (scenes are about the same length).
            const left = ((now() - started) / n) * (total - n);
            const mins = Math.ceil(left / 60000);
            const eta = n < total ? ` · about ${mins} min left` : '';
            setBuildStatus(`Building scene ${n} / ${total}${eta} · keep this screen open`);
          },
        },
      );
      const url = URL.createObjectURL(result.video);
      const seconds = result.durations.reduce((a, b) => a + b, 0);
      setVideo({ url, downloadUrl: url, fileName: name, seconds, local: true, orientation });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      wakeLock?.release().catch(() => {});
      setBuildStatus('');
    }
  };

  // Old way, only for phones that cannot build videos themselves: uploads every
  // image and voice to Vercel Blob (about 340 uploads for 160 scenes, out of
  // 2,000 free per 30 days) and builds on the server.
  const buildOnServer = async (name: string) => {
    const run = newId();
    const total = cards.length * 2 + (logo ? 1 : 0);
    let done = 0;
    setBuildStatus(`Uploading 0 / ${total}`);
    // Retry each file a few times: with 80+ uploads on a phone connection,
    // one dropped request should not fail the whole video.
    const send = async (path: string, body: Blob) => {
      let r: Awaited<ReturnType<typeof upload>> | undefined;
      for (let attempt = 1; !r; attempt++) {
        try {
          r = await upload(path, body, { access: 'public', handleUploadUrl: '/api/blob-upload' });
        } catch (e) {
          if (attempt >= 3) throw new Error(`Upload of ${path.split('/').pop()} failed: ${e instanceof Error ? e.message : e}`);
          await new Promise((ok) => setTimeout(ok, 1500 * attempt));
        }
      }
      done++;
      setBuildStatus(`Uploading ${done} / ${total}`);
      return r.url;
    };
    // Upload a few at a time so a phone connection is not swamped.
    const items: { imageUrl: string; audioUrl: string }[] = Array(cards.length);
    const queue = cards.map((c, i) => ({ c, i }));
    const worker = async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const { c, i } = job;
        const [imageUrl, audioUrl] = await Promise.all([
          send(`inputs/${run}/img-${i + 1}.${extOf(c.image!.file.name, 'jpg')}`, c.image!.file),
          send(`inputs/${run}/voice-${i + 1}.mp3`, c.audio!.blob),
        ]);
        items[i] = { imageUrl, audioUrl };
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    const logoBody =
      logo && logoAspect && activeLogoSettings
        ? {
            url: await send(`inputs/${run}/logo.png`, await (await fetch(logo)).blob()),
            ...logoPlacement(activeLogoSettings, logoAspect, orientation),
          }
        : undefined;

    setBuildStatus('Building video… keep this screen open (about 1 min)');
    const res = await fetch('/api/render', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items, logo: logoBody, orientation }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error?.message ?? `Video build failed (${res.status})`);
    // Pull the video onto the phone, then delete it from Blob storage so
    // nothing is left behind. If that fails, fall back to the online link
    // (the server deletes leftovers after a day anyway).
    setBuildStatus('Saving video to this phone…');
    try {
      const vr = await fetch(data.videoUrl);
      if (!vr.ok) throw new Error(`Video fetch failed (${vr.status})`);
      const local = URL.createObjectURL(await vr.blob());
      setVideo({ url: local, downloadUrl: local, fileName: name, seconds: data.totalSeconds, local: true, orientation });
      fetch('/api/delete-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: data.videoUrl }),
      }).catch(() => {});
    } catch {
      setVideo({ url: data.videoUrl, downloadUrl: data.downloadUrl, fileName: name, seconds: data.totalSeconds, local: false, orientation });
    }
  };

  const startOver = () => {
    if (!confirm('Clear the script and all voices?')) return;
    cards.forEach((c) => {
      if (c.audio) URL.revokeObjectURL(c.audio.url);
      if (c.image) URL.revokeObjectURL(c.image.url);
    });
    setCards([]);
    setScript('');
    setVideo(null);
    setThumbnail(null);
    setManualThumb(false);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/80 backdrop-blur sticky top-0 z-20">
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <h1 className="font-bold flex items-center gap-2">
            <Film className="w-5 h-5 text-indigo-400" /> Reel Maker
          </h1>
          <div className="flex items-center gap-3 text-xs">
            {cards.length > 0 && (
              <span className="text-slate-400">
                🎙 {voiceCount}/{cards.length} · 🖼 {imageCount}/{cards.length}
              </span>
            )}
            <Link href="/" className="text-indigo-400 hover:text-indigo-300">
              Single voice
            </Link>
            <SignOutButton className="text-xs" />
          </div>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-6 space-y-6 pb-40">
        {/* Step 1: script */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">1. Script</h2>
            <span className="text-xs text-slate-500">{charCount(script)} characters</span>
          </div>
          <textarea
            value={script}
            onChange={(e) => setScript(e.target.value)}
            rows={6}
            placeholder="Paste the full script here…"
            className={`${field} resize-y`}
          />
          <p className="text-xs text-slate-500">Each paragraph (line) becomes one voice. Put each voice on its own line.</p>
          <div className="space-y-1">
            <span className="text-xs text-slate-400">Video shape</span>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Video shape">
              {ORIENTATION_CHOICES.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={orientation === o.value}
                  disabled={!!buildStatus}
                  onClick={() => setOrientation(o.value)}
                  className={`flex items-center gap-3 p-3 rounded-xl border text-left disabled:opacity-50 ${
                    orientation === o.value
                      ? 'border-indigo-500 bg-indigo-500/10 text-slate-100'
                      : 'border-slate-800 text-slate-400 hover:bg-slate-900'
                  }`}
                >
                  <span
                    aria-hidden
                    className={`shrink-0 rounded-sm border-2 ${orientation === o.value ? 'border-indigo-400' : 'border-slate-600'} ${
                      o.value === 'vertical' ? 'w-4 h-7' : 'w-7 h-4'
                    }`}
                  />
                  <span>
                    <span className="block text-sm font-medium">{o.label}</span>
                    <span className="block text-xs text-slate-500">{o.hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button onClick={split} disabled={!script.trim()} className={btnPrimary}>
              <Scissors className="w-4 h-4" /> Split into voices
            </button>
            <button onClick={() => setShowSettings((s) => !s)} className={btnGhost}>
              <Settings2 className="w-4 h-4" /> Settings
            </button>
            {(cards.length > 0 || script) && (
              <button onClick={startOver} className={btnGhost}>
                <RotateCcw className="w-4 h-4" /> Start over
              </button>
            )}
          </div>

          {showSettings && (
            <div className="grid gap-3 sm:grid-cols-2 p-4 rounded-xl border border-slate-800 bg-slate-900/60">
              <label className="space-y-1 sm:col-span-2">
                <span className="text-xs text-slate-400">Image style (used for every image prompt)</span>
                <input value={style} onChange={(e) => setStyle(e.target.value)} className={field} />
              </label>
              <p className="text-xs text-slate-500 sm:col-span-2">
                Voice: fixed documentary narrator (Charon). It is set in the app&apos;s code, not here.
              </p>
            </div>
          )}
        </section>

        {cards.length > 0 && (
          <>
            {/* Step 2: prompts */}
            <section className="space-y-3">
              <h2 className="font-semibold">2. Image prompts</h2>
              <div className="flex flex-wrap gap-2">
                <button onClick={writePrompts} disabled={promptsBusy} className={btnPrimary}>
                  {promptsBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
                  Write image prompts
                </button>
                <button
                  onClick={() => copy(allPrompts, 'all')}
                  disabled={!cards.some((c) => c.prompt)}
                  className={btnGhost}
                >
                  {copied === 'all' ? <Check className="w-4 h-4" /> : <ClipboardCopy className="w-4 h-4" />}
                  Copy all prompts
                </button>
              </div>
              {promptsBusy && cards.length > 25 && (
                <p className="text-xs text-slate-400">Long script: this can take up to a minute or two.</p>
              )}
              {promptsError && <p className="text-sm text-red-400 break-words">{promptsError}</p>}
              {manualPrompts && (
                <div className="space-y-2 p-4 rounded-xl border border-amber-500/30 bg-amber-500/5 text-sm">
                  <p className="text-amber-200">
                    Automatic prompts aren&apos;t set up yet. Copy this into ChatGPT, then paste its answer below.
                  </p>
                  <button
                    onClick={() => copy(buildInstruction(cards.map((c) => c.text), style, orientation), 'chatgpt')}
                    className={btnGhost}
                  >
                    {copied === 'chatgpt' ? <Check className="w-4 h-4" /> : <ClipboardCopy className="w-4 h-4" />}
                    Copy request for ChatGPT
                  </button>
                  <textarea
                    value={pasted}
                    onChange={(e) => setPasted(e.target.value)}
                    rows={4}
                    placeholder={'1. ...\n2. ...'}
                    className={field}
                  />
                  <button onClick={applyPasted} disabled={!pasted.trim()} className={btnPrimary}>
                    Use these prompts
                  </button>
                </div>
              )}
            </section>

            {/* Thumbnail */}
            <section className="space-y-3">
              <h2 className="font-semibold">Thumbnail</h2>
              <p className="text-sm text-slate-400">
                The AI reads the whole story and picks one thumbnail, with the Bengali text written into the prompt.
                {orientation === 'landscape' ? ' Shape: 16:9 YouTube thumbnail.' : ' Shape: 9:16 reel cover.'}
              </p>
              <div className="flex flex-wrap gap-2">
                {thumbnail ? (
                  <button onClick={writeThumbnail} disabled={thumbBusy} className={btnGhost}>
                    {thumbBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                    Try again
                  </button>
                ) : (
                  <button onClick={writeThumbnail} disabled={thumbBusy} className={btnPrimary}>
                    {thumbBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}
                    Make thumbnail prompt
                  </button>
                )}
              </div>
              {manualThumb && (
                <div className="space-y-2 p-4 rounded-xl border border-amber-500/30 bg-amber-500/5 text-sm">
                  <p className="text-amber-200">
                    Automatic prompts aren&apos;t set up yet. Copy this into ChatGPT, then paste its answer below.
                  </p>
                  <button
                    onClick={() =>
                      copy(buildThumbnailInstruction(cards.map((c) => c.text), orientation, thumbnail, true), 'thumb-chatgpt')
                    }
                    className={btnGhost}
                  >
                    {copied === 'thumb-chatgpt' ? <Check className="w-4 h-4" /> : <ClipboardCopy className="w-4 h-4" />}
                    Copy request for ChatGPT
                  </button>
                  <textarea
                    value={pastedThumb}
                    onChange={(e) => setPastedThumb(e.target.value)}
                    rows={6}
                    placeholder={'KIND: ...\nTEXT: ...\nTITLE: ...\nSCENE: ...\nHASHTAGS: ...\nDESCRIPTION: ...'}
                    className={field}
                  />
                  <button onClick={applyPastedThumb} disabled={!pastedThumb.trim()} className={btnPrimary}>
                    Use this thumbnail
                  </button>
                </div>
              )}
              {thumbnail && (
                <div className="space-y-3 p-4 rounded-xl border border-slate-800 bg-slate-900/60 text-sm">
                  <p className="text-xs text-slate-400">Picture: {THUMBNAIL_KINDS[thumbnail.kind]}</p>
                  <label className="block space-y-1">
                    <span className="text-slate-300">Text on the thumbnail</span>
                    <input
                      value={thumbnail.text}
                      onChange={(e) => setThumbnail({ ...thumbnail, text: e.target.value })}
                      className={`${field} text-base`}
                    />
                  </label>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-300">Image prompt</span>
                      <button
                        onClick={() => copy(thumbnailPrompt(thumbnail, style, orientation), 'thumb-prompt')}
                        className={btnGhost}
                      >
                        {copied === 'thumb-prompt' ? <Check className="w-4 h-4" /> : <ClipboardCopy className="w-4 h-4" />}
                        Copy prompt
                      </button>
                    </div>
                    <p className="whitespace-pre-wrap rounded-lg bg-slate-950/80 border border-slate-800 p-3 text-slate-300">
                      {thumbnailPrompt(thumbnail, style, orientation)}
                    </p>
                  </div>
                  {thumbnail.title && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-300">YouTube title</span>
                        <button onClick={() => copy(thumbnail.title, 'thumb-title')} className={btnGhost}>
                          {copied === 'thumb-title' ? <Check className="w-4 h-4" /> : <ClipboardCopy className="w-4 h-4" />}
                          Copy title
                        </button>
                      </div>
                      <p className="rounded-lg bg-slate-950/80 border border-slate-800 p-3 text-slate-100">{thumbnail.title}</p>
                    </div>
                  )}
                  {thumbnail.description && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-300">YouTube description</span>
                        <button onClick={() => copy(youtubeDescription(thumbnail), 'thumb-desc')} className={btnGhost}>
                          {copied === 'thumb-desc' ? <Check className="w-4 h-4" /> : <ClipboardCopy className="w-4 h-4" />}
                          Copy description
                        </button>
                      </div>
                      <p className="whitespace-pre-wrap rounded-lg bg-slate-950/80 border border-slate-800 p-3 text-slate-100">
                        {youtubeDescription(thumbnail)}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Step 3 + 4: voices and images */}
            <section className="space-y-3">
              <h2 className="font-semibold">3. Voices and images</h2>
              <div className="flex flex-wrap gap-2">
                <button onClick={makeAllVoices} disabled={voicesBusy || voiceCount === cards.length} className={btnPrimary}>
                  {voicesBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mic className="w-4 h-4" />}
                  {voicesBusy ? 'Making voices…' : 'Make all voices'}
                </button>
                <button onClick={() => imageInput.current?.click()} className={btnGhost}>
                  <ImagePlus className="w-4 h-4" />
                  {imageCount > 0 && imageCount < cards.length
                    ? `Pick remaining images (${cards.length - imageCount} left)`
                    : 'Pick all images'}
                </button>
                {imageCount > 0 && (
                  <button onClick={clearImages} className={btnGhost}>
                    <Trash2 className="w-4 h-4" /> Clear images
                  </button>
                )}
                <input
                  ref={imageInput}
                  type="file"
                  accept={IMAGE_TYPES}
                  multiple
                  hidden
                  onChange={(e) => {
                    pickAllImages(e.target.files);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={singleImageInput}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => {
                    pickOneImage(e.target.files);
                    e.target.value = '';
                  }}
                />
              </div>
              <p className="text-xs text-slate-500">
                Images are matched in the order you downloaded them. Use the arrows to move an image up or down. If
                your phone stops at 100, pick the first 100, then tap the button again for the rest.
              </p>

              <ol className="space-y-3">
                {cards.map((c, i) => {
                  const n = charCount(c.text);
                  return (
                    <li key={c.id} className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-semibold text-indigo-300">Voice {i + 1}</span>
                        <div className="flex items-center gap-0.5">
                          <span className="text-xs mr-2 text-slate-500">{n} chars</span>
                          <button title="Split in two" onClick={() => splitCard(i)} className={iconBtn}>
                            <Scissors className="w-4 h-4" />
                          </button>
                          <button
                            title="Merge with next"
                            onClick={() => mergeWithNext(i)}
                            disabled={i === cards.length - 1}
                            className={iconBtn}
                          >
                            <Merge className="w-4 h-4" />
                          </button>
                          <button title="Delete" onClick={() => removeCard(i)} className={iconBtn}>
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      <textarea
                        value={c.text}
                        onChange={(e) => update(c.id, { text: e.target.value })}
                        rows={2}
                        className={`${field} resize-y`}
                      />

                      <div className="flex gap-2 items-start">
                        <textarea
                          value={c.prompt}
                          onChange={(e) => update(c.id, { prompt: e.target.value })}
                          rows={2}
                          placeholder="Image prompt"
                          className={`${field} resize-y text-xs text-slate-300`}
                        />
                        <button
                          title="Copy prompt"
                          onClick={() => copy(c.prompt, c.id)}
                          disabled={!c.prompt}
                          className={`${iconBtn} mt-1`}
                        >
                          {copied === c.id ? <Check className="w-4 h-4 text-emerald-400" /> : <ClipboardCopy className="w-4 h-4" />}
                        </button>
                      </div>

                      <div className="flex gap-3 items-center">
                        <div className="flex flex-col items-center gap-1">
                          <button
                            onClick={() => {
                              singleImageTarget.current = c.id;
                              singleImageInput.current?.click();
                            }}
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
                            <button title="Move image up" onClick={() => moveImage(i, -1)} disabled={i === 0} className={iconBtn}>
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              title="Move image down"
                              onClick={() => moveImage(i, 1)}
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
                            onClick={() => makeVoice(c.id)}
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
                    </li>
                  );
                })}
              </ol>
            </section>

            {/* Step 5: build */}
            <section className="space-y-3">
              <h2 className="font-semibold">4. Video</h2>
              <div className="p-3 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3">
                <div className="flex items-center gap-3">
                  <div className="w-14 h-14 shrink-0 rounded-lg border border-slate-700 bg-[repeating-conic-gradient(#334155_0_25%,#1e293b_0_50%)] bg-[length:12px_12px] flex items-center justify-center overflow-hidden">
                    {logo ? (
                      // eslint-disable-next-line @next/next/no-img-element -- local data URL preview
                      <img src={logo} alt="Your logo" className="max-w-full max-h-full object-contain" />
                    ) : (
                      <ImagePlus className="w-5 h-5 text-slate-500" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm">{logo ? 'Logo added' : 'Logo (optional)'}</p>
                    <p className="text-xs text-slate-500">
                      {logo ? 'Move and resize it below. Saved on this phone.' : 'Adds your logo to every image of the video.'}
                    </p>
                  </div>
                  <button onClick={() => logoInput.current?.click()} disabled={!!buildStatus} className={btnGhost}>
                    {logo ? 'Change' : 'Add logo'}
                  </button>
                  {logo && (
                    <button onClick={removeLogo} disabled={!!buildStatus} className={btnGhost} aria-label="Remove logo">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                  <input
                    ref={logoInput}
                    type="file"
                    accept="image/*"
                    hidden
                    onChange={(e) => {
                      pickLogo(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </div>
                {logo && logoAspect && activeLogoSettings && (
                  <LogoPreview
                    logo={logo}
                    aspect={logoAspect}
                    settings={activeLogoSettings}
                    orientation={orientation}
                    onChange={changeLogoSettings}
                    background={cards.find((c) => c.image)?.image?.url}
                    disabled={!!buildStatus}
                  />
                )}
              </div>
              {video && (
                <div className="space-y-3">
                  <video
                    src={video.url}
                    controls
                    playsInline
                    className={`w-full mx-auto rounded-xl bg-black ${video.orientation === 'landscape' ? '' : 'max-w-xs'}`}
                  />
                  <a href={video.downloadUrl} download={video.fileName} className={`${btnPrimary} w-full bg-emerald-600 hover:bg-emerald-500`}>
                    Download MP4 ({Math.round(video.seconds)} s)
                  </a>
                  <p className="text-xs text-slate-500 text-center">
                    {video.local
                      ? 'The video is only on this phone now. Download it before closing this page.'
                      : 'The video link expires after about a day.'}
                  </p>
                </div>
              )}
            </section>
          </>
        )}

        {error && <p className="text-sm text-red-400 break-words">{error}</p>}
      </main>

      {cards.length > 0 && (
        <div className="fixed bottom-0 inset-x-0 border-t border-slate-800 bg-slate-900/95 backdrop-blur p-3 z-20">
          <div className="max-w-3xl mx-auto">
            <button onClick={buildVideo} disabled={!ready || !!buildStatus} className={`${btnPrimary} w-full py-3`}>
              {buildStatus ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> {buildStatus}
                </>
              ) : ready ? (
                <>
                  <Sparkles className="w-4 h-4" /> Build video
                </>
              ) : (
                `Need ${cards.length - voiceCount} voices and ${cards.length - imageCount} images`
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
