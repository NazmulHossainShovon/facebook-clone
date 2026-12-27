'use client';

import { useState } from 'react';
import type { PhoneScene, Resolution } from '@/lib/phone-video';

interface Report {
  [key: string]: string | number | boolean;
}

// Tests whether this phone can build a long reel by itself (no uploads).
// "Phone test" uses made-up scenes; "Build on this phone" uses the picked files.
export default function PhoneTest({ picked }: { picked: PhoneScene[] }) {
  const [count, setCount] = useState(160);
  const [animate, setAnimate] = useState(false);
  const [resolution, setResolution] = useState<Resolution>(1080);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [video, setVideo] = useState<string | null>(null);

  const device = (): Report => {
    const nav = navigator as Navigator & { deviceMemory?: number };
    return {
      browser: navigator.userAgent,
      memoryGB: nav.deviceMemory ?? 'unknown',
      cpuCores: navigator.hardwareConcurrency ?? 'unknown',
    };
  };

  const run = async (source: 'test' | 'picked') => {
    setBusy(true);
    setError(null);
    setReport(null);
    if (video) URL.revokeObjectURL(video);
    setVideo(null);
    const info: Report = { ...device() };
    try {
      // Loaded only on tap: the video library is browser-only and fairly large.
      const [{ buildVideoOnPhone, checkPhoneSupport }, { makeTestScenes }] = await Promise.all([
        import('@/lib/phone-video'),
        import('@/lib/phone-test'),
      ]);
      Object.assign(info, { animation: animate, resolution: `${resolution}p` });
      const support = await checkPhoneSupport('vertical', resolution);
      Object.assign(info, {
        webCodecs: support.webCodecs,
        h264Video: support.video,
        phoneAacSound: support.nativeAac,
      });
      setReport({ ...info });

      let scenes = picked;
      if (source === 'test') {
        const t = performance.now();
        scenes = await makeTestScenes(count, (n) => setStatus(`Making test scenes ${n} / ${count}…`));
        info.makeScenesSeconds = ((performance.now() - t) / 1000).toFixed(1);
      }
      const result = await buildVideoOnPhone(scenes, {
        orientation: 'vertical',
        animate,
        resolution,
        onProgress: (n, total) => setStatus(`Building scene ${n} / ${total}… keep this screen open`),
      });
      const seconds = result.durations.reduce((a, b) => a + b, 0);
      Object.assign(info, {
        scenes: scenes.length,
        videoMinutes: (seconds / 60).toFixed(1),
        buildSeconds: (result.timings.totalMs / 1000).toFixed(1),
        sizeMB: (result.video.size / 1e6).toFixed(1),
        frames: result.frames,
        framesPerSecondBuilt: (result.frames / (result.timings.totalMs / 1000)).toFixed(1),
        savedTo: result.storage,
        soundEncoder: result.audioEncoder === 'native' ? 'phone (AAC)' : 'backup (AAC)',
      });
      setVideo(URL.createObjectURL(result.video));
      setReport({ ...info, result: 'OK' });
      setStatus('');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      setReport({ ...info, result: 'FAILED', error: msg });
      setStatus('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3 rounded-xl border border-indigo-800 bg-indigo-950/30 p-4">
      <h2 className="font-semibold">Phone test (no uploads)</h2>
      <p className="text-sm text-neutral-400">
        Builds a video on this phone with made-up pictures and voices, to check the phone can handle a long reel.
        Keep the screen on and this page open until it finishes. Then take a screenshot of the results.
      </p>
      <label className="flex items-center gap-2 text-sm">
        Scenes
        <input
          type="number"
          min={1}
          max={300}
          value={count}
          onChange={(e) => setCount(Math.max(1, Math.min(300, Number(e.target.value) || 1)))}
          className="w-24 rounded bg-neutral-900 border border-neutral-700 px-2 py-1"
        />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={animate} onChange={(e) => setAnimate(e.target.checked)} disabled={busy} />
        Animation (slow zoom / pan and fades — much slower to build)
      </label>
      <label className="flex items-center gap-2 text-sm">
        Size
        <select
          value={resolution}
          onChange={(e) => setResolution(Number(e.target.value) as Resolution)}
          disabled={busy}
          className="rounded bg-neutral-900 border border-neutral-700 px-2 py-1"
        >
          <option value={1080}>1080p (sharpest)</option>
          <option value={720}>720p (faster, smaller)</option>
        </select>
      </label>
      <button
        onClick={() => run('test')}
        disabled={busy}
        className="w-full rounded-lg bg-indigo-600 py-3 font-semibold disabled:opacity-40"
      >
        {busy ? status || 'Working…' : `Run phone test (${count} scenes${animate ? ', animated' : ''}, ${resolution}p)`}
      </button>
      {picked.length > 0 && (
        <button
          onClick={() => run('picked')}
          disabled={busy}
          className="w-full rounded-lg border border-indigo-600 py-3 font-semibold disabled:opacity-40"
        >
          Build on this phone with the {picked.length} picked pairs
        </button>
      )}
      {error && <p className="text-sm text-red-400 break-words">{error}</p>}
      {report && (
        <pre className="text-xs text-neutral-300 whitespace-pre-wrap break-words">{JSON.stringify(report, null, 2)}</pre>
      )}
      {video && (
        <div className="space-y-2">
          <video src={video} controls playsInline className="w-full rounded-lg bg-black" />
          <a
            href={video}
            download="phone-test.mp4"
            className="block text-center rounded-lg bg-emerald-600 py-3 font-semibold"
          >
            Save video to phone
          </a>
        </div>
      )}
    </section>
  );
}
