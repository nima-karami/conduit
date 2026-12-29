import { copyFileSync, cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { bundleBoundaries } from './bundle-boundaries.mjs';
import { monacoDompurify } from './monaco-dompurify.mjs';

const common = { bundle: true, sourcemap: true, logLevel: 'info', target: 'es2022' };

// Electron main process.
const main = {
  ...common,
  plugins: [bundleBoundaries('desktop/main')],
  entryPoints: ['apps/desktop/main/main.ts'],
  outfile: 'out/main.js',
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
};

// Electron preload (runs in the renderer with Node access, bridges via contextBridge).
const preload = {
  ...common,
  plugins: [bundleBoundaries('desktop/preload')],
  entryPoints: ['apps/desktop/preload/index.ts'],
  outfile: 'out/preload.js',
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
};

const contentSearchWorker = {
  ...common,
  entryPoints: ['packages/workspace/workbench/content-search-worker.ts'],
  outfile: 'out/content-search-worker.js',
  platform: 'node',
  format: 'cjs',
};

export const serverShell = {
  ...common,
  plugins: [bundleBoundaries('engine')],
  entryPoints: {
    main: 'apps/engine/main.ts',
    supervise: 'apps/engine/supervise.ts',
    'folder-process': 'apps/engine/workbench/folders/folder-process.ts',
    'content-search-worker': 'packages/workspace/workbench/content-search-worker.ts',
    'search-worker': 'apps/engine/library/search-worker.ts',
    'terminal-lines-worker': 'apps/engine/workbench/find/terminal-lines-worker.ts',
    'instance-names': 'packages/workspace/runtime/instance-names.ts',
  },
  outdir: 'out/server',
  platform: 'node',
  format: 'cjs',
};

// Renderer (React + xterm). Imported CSS is emitted as <out>/webview.css. A function of the output
// dir so packages/client/appearance/font-bundle.test.ts can build the real renderer bundle into a temp dir.
export const webBuild = (out = 'out') => ({
  ...common,
  entryPoints: ['packages/client/index.tsx'],
  outfile: `${out}/webview.js`,
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  plugins: [monacoDompurify, bundleBoundaries('client')],
  // Without this esbuild bundles React's development build, which also runs the profiler on every
  // commit (performance.measure per render) and keeps per-fiber debug stacks.
  define: { 'process.env.NODE_ENV': '"production"' },
  // .ttf = Monaco's codicon font and our bundled faces (packages/client/appearance/fonts.css); .avif = the backgrounds' still pictures; .woff/.woff2 = KaTeX
  // math fonts (referenced by katex.min.css). Without these loaders esbuild errors on the url()s.
  loader: { '.avif': 'file', '.ttf': 'file', '.woff': 'file', '.woff2': 'file' },
});
const web = webBuild();

// What the page's start screen runs while the app's code is on its way (./browser-client.mjs
// builds the browser's).
const startScreen = {
  ...common,
  plugins: [bundleBoundaries('client')],
  entryPoints: {
    start: 'packages/client/start/start-screen.ts',
    'start-worker': 'packages/client/start/start-worker.ts',
  },
  outdir: 'out',
  platform: 'browser',
  format: 'iife',
};

// Our TS worker adds the type-definition and implementation methods Monaco doesn't expose.
const monacoWorker = {
  ...common,
  plugins: [bundleBoundaries('client')],
  entryPoints: {
    'monaco-editor.worker': 'monaco-editor/esm/vs/editor/editor.worker.js',
    'ts.worker': 'packages/client/ts.worker.ts',
    'scene.worker': 'packages/client/themes/scene-worker.ts',
    'gpu.worker': 'packages/client/motion/gpu-worker.ts',
    'monaco-html.worker': 'monaco-editor/esm/vs/language/html/html.worker.js',
    'monaco-css.worker': 'monaco-editor/esm/vs/language/css/css.worker.js',
    'monaco-json.worker': 'monaco-editor/esm/vs/language/json/json.worker.js',
  },
  outdir: 'out',
  platform: 'browser',
  format: 'iife',
};

// pdf.js renders off the main thread in a dedicated worker, bundled separately
// (like the Monaco workers above) so pdf-setup.ts can point GlobalWorkerOptions at
// out/pdf.worker.js. The worker is an ES module (.mjs) → format must be 'esm'.
const pdfWorker = {
  ...common,
  entryPoints: { 'pdf.worker': 'pdfjs-dist/build/pdf.worker.min.mjs' },
  outdir: 'out',
  platform: 'browser',
  format: 'esm',
};

const indexHtml = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; worker-src 'self' blob:; connect-src 'self';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="icon" type="image/png" href="./logo.png">
<link rel="stylesheet" href="./webview.css">
<!-- No background here: webview.css is render-blocking, so the theme's own ground paints
     on the first frame. A literal colour would out-rank it (this style block comes after
     the sheet) and pin every theme to one near-black. -->
<style>html,body{margin:0;height:100vh;overflow:hidden;}</style>
</head>
<body><div id="root"></div>
<div id="start"><img src="./logo.png" width="132" height="132" alt="" decoding="sync"><p>Control your agents from anywhere</p></div>
<script src="./start.js"></script><script src="./webview.js"></script></body>
</html>`;

export function writeHtml(out = 'out') {
  mkdirSync(out, { recursive: true });
  writeFileSync(`${out}/index.html`, indexHtml);
  // Copy app logos into the renderer bundle so they're available as ./logo.png and (dev
  // builds) ./logo-dev.png — the top bar swaps to the dev-badged logo when about.isDev.
  copyFileSync('packages/assets/logo.png', `${out}/logo.png`);
  copyFileSync('apps/desktop/assets/logo-dev.png', `${out}/logo-dev.png`);
  // The OFL travels with the font files esbuild emits into out/ (and so into app.asar).
  copyFileSync('THIRD_PARTY_NOTICES.txt', `${out}/THIRD_PARTY_NOTICES.txt`);
  cpSync('packages/assets/fonts/licenses', `${out}/licenses/fonts`, { recursive: true });
}

const watch = process.argv.includes('--watch');
// Run as a script, not imported. Windows hands back either drive-letter case.
const samePath = (a, b) =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const invoked =
  !!process.argv[1] && samePath(resolve(process.argv[1]), fileURLToPath(import.meta.url));
const all = [
  main,
  preload,
  web,
  startScreen,
  monacoWorker,
  pdfWorker,
  contentSearchWorker,
  serverShell,
];

if (invoked && watch) {
  const ctxs = await Promise.all(all.map((c) => esbuild.context(c)));
  await Promise.all(ctxs.map((c) => c.watch()));
  writeHtml();
} else if (invoked) {
  await Promise.all(all.map((c) => esbuild.build(c)));
  writeHtml();
}
