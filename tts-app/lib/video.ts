import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { frameSize, type LogoPlacement, type Orientation } from '@/lib/logo';

export interface Scene {
  imagePath: string;
  audioPath: string;
}

function runFfmpeg(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      reject(new Error('ffmpeg binary not found'));
      return;
    }
    const proc = spawn(ffmpegPath, ['-hide_banner', '-y', ...args]);
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      // Keep only the tail so a long run doesn't grow memory.
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(stderr);
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-2000)}`));
    });
  });
}

// Reads the length of an audio file in seconds from ffmpeg's own output.
export async function getAudioDuration(audioPath: string): Promise<number> {
  const out = await runFfmpeg(['-i', audioPath, '-f', 'null', '-']);
  // The last "time=" in the progress output is the decoded length.
  const times = [...out.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  const last = times.at(-1);
  if (!last) throw new Error(`Could not read duration of ${path.basename(audioPath)}`);
  return Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
}

export interface FrameLogo extends LogoPlacement {
  path: string;
}

// Turns any image into one frame (1080x1920 vertical or 1920x1080 landscape):
// the image fitted in the middle,
// with a blurred, zoomed copy of itself filling the empty space behind it.
// Optionally draws a logo on top, at an exact spot and width (its height
// follows the logo's shape). Placement maths lives in lib/logo.ts.
async function makeFrame(imagePath: string, outPath: string, orientation: Orientation, logo?: FrameLogo): Promise<void> {
  const { w: WIDTH, h: HEIGHT } = frameSize(orientation);
  let filter =
    `[0:v]split[a][b];` +
    `[a]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT},boxblur=30:3[bg];` +
    `[b]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease[fg];` +
    `[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1`;
  const inputs = ['-i', imagePath];
  if (logo) {
    inputs.push('-i', logo.path);
    filter +=
      `[base];[1:v]format=rgba,scale=${logo.width}:-1[logo];` +
      `[base][logo]overlay=${logo.x}:${logo.y}`;
  }
  await runFfmpeg([...inputs, '-filter_complex', filter, '-frames:v', '1', '-q:v', '2', outPath]);
}

export interface BuildResult {
  outputPath: string;
  durations: number[];
  timings: { framesMs: number; encodeMs: number };
}

// Each image is repeated about once a second (never more often), instead of
// 30 times a second. The picture looks the same, but there are ~40x fewer
// frames to encode: a 116-scene, 22-minute video takes seconds instead of
// minutes, which keeps long stories inside Vercel's 300-second limit.
// Scene changes still land exactly where each voice ends.
const MAX_HOLD_SECONDS = 1;

// Builds one MP4 where each image stays on screen exactly as long as its audio.
// Works one scene at a time so memory stays low (Vercel free plan: 2 GB).
export async function buildVideo(
  scenes: Scene[],
  workDir: string,
  logo?: FrameLogo,
  orientation: Orientation = 'vertical',
): Promise<BuildResult> {
  const t0 = Date.now();
  const durations: number[] = [];
  const frames: string[] = [];
  for (let i = 0; i < scenes.length; i++) {
    const framePath = path.join(workDir, `frame-${i}.jpg`);
    await makeFrame(scenes[i].imagePath, framePath, orientation, logo);
    frames.push(framePath);
    durations.push(await getAudioDuration(scenes[i].audioPath));
  }
  const t1 = Date.now();

  // The picture track: a list of "show this frame for N seconds" lines
  // (ffmpeg's concat format). Long scenes are cut into ~1-second pieces of
  // the same frame, so players and seeking get a regular stream of frames.
  const lines: string[] = [];
  for (let i = 0; i < scenes.length; i++) {
    const pieces = Math.max(1, Math.ceil(durations[i] / MAX_HOLD_SECONDS));
    for (let k = 0; k < pieces; k++) {
      lines.push(`file '${frames[i]}'`, `duration ${(durations[i] / pieces).toFixed(6)}`);
    }
  }
  // The concat format ignores the last duration unless the file is repeated.
  lines.push(`file '${frames.at(-1)}'`);
  const listPath = path.join(workDir, 'frames.txt');
  await fs.writeFile(listPath, lines.join('\n'));

  // One ffmpeg run: the picture track plus all voices joined, in one MP4.
  const args = ['-f', 'concat', '-safe', '0', '-i', listPath];
  scenes.forEach((scene) => args.push('-i', scene.audioPath));
  const n = scenes.length;
  let filter = '';
  for (let i = 0; i < n; i++) {
    filter += `[${i + 1}:a]aresample=44100,aformat=channel_layouts=stereo[a${i}];`;
  }
  for (let i = 0; i < n; i++) filter += `[a${i}]`;
  filter += `concat=n=${n}:v=0:a=1[a]`;

  const outputPath = path.join(workDir, 'video.mp4');
  args.push(
    '-filter_complex', filter,
    '-map', '0:v', '-map', '[a]',
    '-fps_mode', 'vfr', '-video_track_timescale', '90000',
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage', '-crf', '26',
    '-pix_fmt', 'yuv420p', '-g', '60',
    '-c:a', 'aac', '-b:a', '128k',
    '-movflags', '+faststart',
    outputPath,
  );
  await runFfmpeg(args);
  const t2 = Date.now();

  await fs.access(outputPath);
  return { outputPath, durations, timings: { framesMs: t1 - t0, encodeMs: t2 - t1 } };
}
