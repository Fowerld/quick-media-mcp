import { context, build } from 'esbuild';
import { cpSync, mkdirSync, existsSync } from 'fs';

const isWatch = process.argv.includes('--watch');

// Validate dependencies
const requiredPaths = {
  '@ffmpeg/ffmpeg worker': 'node_modules/@ffmpeg/ffmpeg/dist/esm/worker.js',
  '@ffmpeg/core JS':      'node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.js',
  '@ffmpeg/core WASM':    'node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm',
  '@ffmpeg/util':         'node_modules/@ffmpeg/util/package.json',
};

const missing = Object.entries(requiredPaths).filter(([, p]) => !existsSync(p));
if (missing.length > 0) {
  console.error('\n❌ Missing dependencies:');
  missing.forEach(([name]) => console.error(`   - ${name}`));
  console.error('\nRun: npm install\n');
  process.exit(1);
}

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
cpSync('node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.js', 'dist/ffmpeg-core.js');
cpSync('node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm', 'dist/ffmpeg-core.wasm');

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
  entryPoints: ['node_modules/@ffmpeg/ffmpeg/dist/esm/worker.js'],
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
