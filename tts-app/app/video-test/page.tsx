'use client';

import { useState } from 'react';
import { upload } from '@vercel/blob/client';
import PhoneTest from './PhoneTest';

interface RenderResult {
  videoUrl: string;
  downloadUrl: string;
  sizeBytes: number;
  totalSeconds: number;
  durations: number[];
  timings: Record<string, number>;
}

// "voice 2" before "voice 10".
const byName = (a: File, b: File) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

export default function VideoTest() {
  const [images, setImages] = useState<File[]>([]);
  const [audios, setAudios] = useState<File[]>([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RenderResult | null>(null);

  const pairs = Math.min(images.length, audios.length);

  const build = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const started = Date.now();
      const send = (file: File, i: number, kind: string) =>
        upload(`inputs/${kind}-${i}-${file.name}`, file, {
          access: 'public',
          handleUploadUrl: '/api/blob-upload',
        });

      let done = 0;
      const total = pairs * 2;
      setStatus(`Uploading 0 / ${total}…`);
      const tick = <T,>(p: Promise<T>) =>
        p.then((r) => {
          done++;
          setStatus(`Uploading ${done} / ${total}…`);
          return r;
        });

      const items = await Promise.all(
        Array.from({ length: pairs }, async (_, i) => {
          const [img, aud] = await Promise.all([
            tick(send(images[i], i, 'image')),
            tick(send(audios[i], i, 'audio')),
          ]);
          return { imageUrl: img.url, audioUrl: aud.url };
        }),
      );
      const uploadMs = Date.now() - started;

      setStatus('Building video on the server…');
      const res = await fetch('/api/render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message ?? `Render failed (${res.status})`);
      setResult({ ...data, timings: { uploadMs, ...data.timings } });
      setStatus('Done');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen bg-neutral-950 text-neutral-100 p-4 max-w-xl mx-auto space-y-5">
      <h1 className="text-xl font-bold">Video build test</h1>

      <PhoneTest
        picked={Array.from({ length: pairs }, (_, i) => ({ image: images[i], audio: audios[i] }))}
      />

      <h2 className="font-semibold pt-2">Your own files</h2>
      <p className="text-sm text-neutral-400">
        Pick images and voices. They are paired by file name order (image 1 + voice 1, …). &quot;Build on this
        phone&quot; above uses them with no uploads; the button below builds on the server (uses Vercel Blob).
      </p>

      <label className="block space-y-1">
        <span className="text-sm font-medium">Images ({images.length})</span>
        <input
          type="file"
          accept="image/*"
          multiple
          onChange={(e) => setImages([...(e.target.files ?? [])].sort(byName))}
          className="block w-full text-sm"
        />
      </label>

      <label className="block space-y-1">
        <span className="text-sm font-medium">Voices ({audios.length})</span>
        <input
          type="file"
          accept="audio/*"
          multiple
          onChange={(e) => setAudios([...(e.target.files ?? [])].sort(byName))}
          className="block w-full text-sm"
        />
      </label>

      {pairs > 0 && (
        <ol className="text-sm text-neutral-300 list-decimal pl-5 space-y-0.5">
          {Array.from({ length: pairs }, (_, i) => (
            <li key={i}>
              {images[i].name} + {audios[i].name}
            </li>
          ))}
        </ol>
      )}
      {images.length !== audios.length && images.length > 0 && audios.length > 0 && (
        <p className="text-sm text-amber-400">
          Counts differ: only the first {pairs} pairs will be used.
        </p>
      )}

      <button
        onClick={build}
        disabled={busy || pairs === 0}
        className="w-full rounded-lg bg-indigo-600 py-3 font-semibold disabled:opacity-40"
      >
        {busy ? status : 'Build video on the server'}
      </button>

      {error && <p className="text-sm text-red-400 break-words">{error}</p>}

      {result && (
        <div className="space-y-3">
          <video src={result.videoUrl} controls playsInline className="w-full rounded-lg bg-black" />
          <a href={result.downloadUrl} className="block text-center rounded-lg bg-emerald-600 py-3 font-semibold">
            Download MP4
          </a>
          <pre className="text-xs text-neutral-400 whitespace-pre-wrap">
            {JSON.stringify(
              {
                videoSeconds: result.totalSeconds.toFixed(1),
                sizeMB: (result.sizeBytes / 1e6).toFixed(2),
                timingsSeconds: Object.fromEntries(
                  Object.entries(result.timings).map(([k, v]) => [k.replace(/Ms$/, ''), (v / 1000).toFixed(1)]),
                ),
              },
              null,
              2,
            )}
          </pre>
        </div>
      )}
    </main>
  );
}
