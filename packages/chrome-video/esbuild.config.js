import { context, build } from 'esbuild';
import { cpSync, mkdirSync, existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const isWatch = process.argv.includes('--watch');

// Resolve dependency paths (works with npm workspaces hoisting)
function findNodeModules() {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (dir !== '/') {
    const candidate = join(dir, 'node_modules');
    if (existsSync(join(candidate, '@ffmpeg/core'))) {
      return candidate;
    }
    dir = dirname(dir);
  }
  throw new Error('Cannot find node_modules with @ffmpeg/core');
}

const nm = findNodeModules();
const ffmpegWorker = join(nm, '@ffmpeg/ffmpeg/dist/esm/worker.js');
const ffmpegCoreJs = join(nm, '@ffmpeg/core/dist/esm/ffmpeg-core.js');
const ffmpegCoreWasm = join(nm, '@ffmpeg/core/dist/esm/ffmpeg-core.wasm');

mkdirSync('dist', { recursive: true });
mkdirSync('dist/icons', { recursive: true });

// Copy static assets
cpSync('src/manifest.json', 'dist/manifest.json');
cpSync('src/popup.html', 'dist/popup.html');
cpSync('src/offscreen.html', 'dist/offscreen.html');
if (existsSync('src/icons')) {
  cpSync('src/icons', 'dist/icons', { recursive: true });
}

// Copy ffmpeg-core files (31MB WASM — MV3 CSP requires local files)
cpSync(ffmpegCoreJs, 'dist/ffmpeg-core.js');
cpSync(ffmpegCoreWasm, 'dist/ffmpeg-core.wasm');

const mainOptions = {
  entryPoints: ['src/background.ts', 'src/popup.ts', 'src/offscreen.ts'],
  bundle: true,
  outdir: 'dist',
  format: 'iife',
  target: 'es2022',
  logLevel: 'info',
};

// Bundle ffmpeg worker separately (must be ESM for module Worker)
const workerOptions = {
  entryPoints: [ffmpegWorker],
  bundle: true,
  outfile: 'dist/ffmpeg-worker.js',
  format: 'esm',
  target: 'es2022',
  logLevel: 'info',
};

if (isWatch) {
  const [mainCtx, workerCtx] = await Promise.all([
    context(mainOptions),
    context(workerOptions),
  ]);
  await Promise.all([mainCtx.watch(), workerCtx.watch()]);
  console.log('Watching for changes...');
} else {
  await Promise.all([build(mainOptions), build(workerOptions)]);
}
