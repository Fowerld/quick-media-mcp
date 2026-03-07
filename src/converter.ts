// WebM to MP4/GIF converter using ffmpeg.wasm
// Loaded lazily and cached for subsequent conversions

import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile } from '@ffmpeg/util';

let ffmpeg: FFmpeg | null = null;
let loadPromise: Promise<void> | null = null;

export interface ConversionProgress {
  phase: 'loading' | 'converting' | 'done' | 'error';
  progress?: number; // 0-100
  message?: string;
}

export type ProgressCallback = (progress: ConversionProgress) => void;

async function ensureFFmpegLoaded(onProgress?: ProgressCallback): Promise<FFmpeg> {
  console.log('[Converter] ensureFFmpegLoaded called');

  if (ffmpeg && ffmpeg.loaded) {
    console.log('[Converter] FFmpeg already loaded');
    return ffmpeg;
  }

  if (loadPromise) {
    console.log('[Converter] Waiting for existing load promise');
    await loadPromise;
    return ffmpeg!;
  }

  console.log('[Converter] Starting FFmpeg load...');
  onProgress?.({ phase: 'loading', message: 'Loading converter...' });

  ffmpeg = new FFmpeg();

  ffmpeg.on('log', ({ message }) => {
    console.log('[FFmpeg]', message);
  });

  ffmpeg.on('progress', ({ progress }) => {
    onProgress?.({
      phase: 'converting',
      progress: Math.round(progress * 100),
      message: `Converting: ${Math.round(progress * 100)}%`
    });
  });

  console.log('[Converter] Loading from unpkg...');
  try {
    loadPromise = ffmpeg.load({
      classWorkerURL: chrome.runtime.getURL('ffmpeg-worker.js'),
      coreURL: chrome.runtime.getURL('ffmpeg-core.js'),
      wasmURL: chrome.runtime.getURL('ffmpeg-core.wasm'),
    }).then(() => {
      console.log('[Converter] FFmpeg load() resolved');
    });

    await loadPromise;
    console.log('[Converter] FFmpeg loaded successfully');
  } catch (e) {
    // Reset so next attempt retries instead of awaiting failed promise
    loadPromise = null;
    ffmpeg = null;

    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes('Invalid URL')) {
      console.error('[Converter] FFmpeg worker URL failed. Check that ffmpeg-worker.js is bundled in dist/');
    } else if (msg.includes('NetworkError') || msg.includes('Failed to fetch')) {
      console.error('[Converter] Failed to fetch ffmpeg core files. Check that ffmpeg-core.js and ffmpeg-core.wasm are in dist/');
    } else if (msg.includes('import')) {
      console.error('[Converter] Dynamic import blocked. Check CSP script-src.');
    }
    console.error('[Converter] FFmpeg load FAILED:', e);
    throw e;
  }

  return ffmpeg;
}

export async function convertWebMToMP4(
  webmBlob: Blob,
  fps: number = 30,
  onProgress?: ProgressCallback
): Promise<Blob> {
  console.log('[Converter] convertWebMToMP4 called, blob size:', webmBlob.size, 'fps:', fps);

  let ff: FFmpeg;
  try {
    ff = await ensureFFmpegLoaded(onProgress);
    console.log('[Converter] FFmpeg ready for conversion');
  } catch (e) {
    console.error('[Converter] Failed to load FFmpeg:', e);
    throw e;
  }

  onProgress?.({ phase: 'converting', progress: 0, message: 'Starting conversion...' });
  console.log('[Converter] Starting ffmpeg exec...');

  // Write input file
  console.log('[Converter] Fetching input blob...');
  const inputData = await fetchFile(webmBlob);
  console.log('[Converter] Writing input file, size:', inputData.length);
  await ff.writeFile('input.webm', inputData);
  console.log('[Converter] Input file written');

  // Convert: copy video/audio streams if possible (fast), re-encode if needed
  // -c:v libx264 -preset ultrafast for speed
  // -c:a aac for audio compatibility
  // -movflags +faststart for web playback
  console.log('[Converter] Starting ffmpeg conversion...');
  // -r forces output framerate — Chrome WebM uses 1000fps timebase causing
  // massive frame duplication without this flag
  await ff.exec([
    '-i', 'input.webm',
    '-r', String(fps),
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-crf', '18',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-movflags', '+faststart',
    'output.mp4'
  ]);
  console.log('[Converter] ffmpeg exec completed');

  // Read output
  console.log('[Converter] Reading output file...');
  const outputData = await ff.readFile('output.mp4');
  console.log('[Converter] Output file read, size:', (outputData as Uint8Array).length);

  // Cleanup
  await ff.deleteFile('input.webm');
  await ff.deleteFile('output.mp4');

  // Convert to Blob (outputData is Uint8Array)
  const mp4Blob = new Blob([new Uint8Array(outputData as Uint8Array)], { type: 'video/mp4' });
  console.log('[Converter] Conversion complete, MP4 size:', mp4Blob.size);

  onProgress?.({ phase: 'done', progress: 100, message: 'Conversion complete!' });

  return mp4Blob;
}

export async function convertWebMToGIF(
  webmBlob: Blob,
  fps: number = 24,
  onProgress?: ProgressCallback
): Promise<Blob> {
  console.log('[Converter] convertWebMToGIF called, blob size:', webmBlob.size, 'fps:', fps);

  const ff = await ensureFFmpegLoaded(onProgress);

  onProgress?.({ phase: 'converting', progress: 0, message: 'Converting to GIF...' });

  const inputData = await fetchFile(webmBlob);
  await ff.writeFile('input.webm', inputData);

  // Two-pass: generate palette first for better quality
  await ff.exec([
    '-i', 'input.webm',
    '-vf', `fps=${fps},scale=-1:-1:flags=lanczos,palettegen`,
    '-y', 'palette.png'
  ]);

  await ff.exec([
    '-i', 'input.webm',
    '-i', 'palette.png',
    '-lavfi', `fps=${fps},scale=-1:-1:flags=lanczos [x]; [x][1:v] paletteuse`,
    'output.gif'
  ]);
  console.log('[Converter] GIF conversion completed');

  const outputData = await ff.readFile('output.gif');
  console.log('[Converter] GIF file read, size:', (outputData as Uint8Array).length);

  await ff.deleteFile('input.webm');
  await ff.deleteFile('palette.png');
  await ff.deleteFile('output.gif');

  const gifBlob = new Blob([new Uint8Array(outputData as Uint8Array)], { type: 'image/gif' });

  onProgress?.({ phase: 'done', progress: 100, message: 'Conversion complete!' });

  return gifBlob;
}

// Preload FFmpeg in background (call this early)
export function preloadFFmpeg(): void {
  ensureFFmpegLoaded().catch(err => {
    console.warn('[Converter] Failed to preload FFmpeg:', err);
  });
}
