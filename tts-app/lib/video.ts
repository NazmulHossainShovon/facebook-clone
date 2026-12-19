import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';

// Reels / Shorts size.
const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;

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

// Turns any image into one 1080x1920 frame: the image fitted in the middle,
// with a blurred, zoomed copy of itself filling the empty space behind it.
// Optional logo in the top-right corner, sized by area so square, wide and
// tall logos all look about as big as a 200x200 square (at most LOGO_MAX_W
// wide and LOGO_MAX_H tall, shape kept). It sits LOGO_MARGIN in from the
// right and LOGO_TOP down, just below where Reels / Shorts draw their buttons.
const LOGO_AREA = 200 * 200;
const LOGO_MAX_W = 320;
const LOGO_MAX_H = 200;
const LOGO_MARGIN = 40;
const LOGO_TOP = 170;

async function makeFrame(imagePath: string, outPath: string, logoPath?: string): Promise<void> {
  let filter =
    `[0:v]split[a][b];` +
    `[a]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT},boxblur=30:3[bg];` +
    `[b]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease[fg];` +
    `[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1`;
  const inputs = ['-i', imagePath];
  if (logoPath) {
    inputs.push('-i', logoPath);
    filter +=
      `[base];[1:v]format=rgba,scale=w='min(${LOGO_MAX_W},min(sqrt(${LOGO_AREA}*iw/ih),${LOGO_MAX_H}*iw/ih))':h=-1[logo];` +
      `[base][logo]overlay=W-w-${LOGO_MARGIN}:${LOGO_TOP}`;
  }
  await runFfmpeg([...inputs, '-filter_complex', filter, '-frames:v', '1', '-q:v', '2', outPath]);
}

export interface BuildResult {
  outputPath: string;
  durations: number[];
  timings: { framesMs: number; clipsMs: number; joinMs: number };
}

// Builds one MP4 where each image stays on screen exactly as long as its audio.
// Works one scene at a time so memory stays low (Vercel free plan: 2 GB).
export async function buildVideo(scenes: Scene[], workDir: string, logoPath?: string): Promise<BuildResult> {
  const t0 = Date.now();
  const durations: number[] = [];
  const frames: string[] = [];
  for (let i = 0; i < scenes.length; i++) {
    const framePath = path.join(workDir, `frame-${i}.jpg`);
    await makeFrame(scenes[i].imagePath, framePath, logoPath);
    frames.push(framePath);
    durations.push(await getAudioDuration(scenes[i].audioPath));
  }
  const t1 = Date.now();

  // 1) One silent video clip per scene. Frame counts come from the running
  //    total of audio time, so rounding never adds up into drift.
  const listPath = path.join(workDir, 'clips.txt');
  const clipLines: string[] = [];
  let elapsed = 0;
  for (let i = 0; i < scenes.length; i++) {
    const startFrame = Math.round(elapsed * FPS);
    elapsed += durations[i];
    const frameCount = Math.max(1, Math.round(elapsed * FPS) - startFrame);
    const clipPath = path.join(workDir, `clip-${i}.mp4`);
    // Decode the image once and repeat that frame with the loop filter.
    // (Looping the input instead re-decodes the JPEG for every frame, which
    // made 40+ scene videos run past Vercel's 5 minute limit.)
    await runFfmpeg([
      '-framerate', String(FPS), '-i', frames[i],
      '-vf', `format=yuv420p,loop=loop=${frameCount - 1}:size=1:start=0`,
      '-frames:v', String(frameCount),
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage', '-crf', '23',
      '-r', String(FPS),
      clipPath,
    ]);
    clipLines.push(`file '${clipPath}'`);
  }
  await fs.writeFile(listPath, clipLines.join('\n'));
  const t2 = Date.now();

  // 2) Join the clips without re-encoding, and lay the voices end to end
  //    as one audio track.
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
    '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', '128k',
    '-movflags', '+faststart',
    outputPath,
  );
  await runFfmpeg(args);
  const t3 = Date.now();

  await fs.access(outputPath);
  return { outputPath, durations, timings: { framesMs: t1 - t0, clipsMs: t2 - t1, joinMs: t3 - t2 } };
}
