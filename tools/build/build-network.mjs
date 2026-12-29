import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import {
  clientPolicy,
  previewBootstrapPolicy,
} from '../../packages/protocol/network/content-security-policy.mjs';
import { buildBrowserClient, buildStartScripts } from './browser-client.mjs';
import { bundleBoundaries } from './bundle-boundaries.mjs';

const [component, flag, out, only] = process.argv.slice(2);
if (!out || flag !== '--out' || !['client', 'server'].includes(component))
  throw Error('Expected client or server --out <dir>');
// `npm run dev:web` serves the app itself from source and takes only the files around it.
const app = only !== '--without-app';
await mkdir(out, { recursive: true });
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
if (component === 'client') {
  const built = app
    ? (await buildBrowserClient({ version, out })).files
    : (await buildStartScripts({ version, out })).outputFiles;
  for (const { path, contents } of built) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  }
  const worker = {
    outdir: out,
    bundle: true,
    platform: 'browser',
    target: 'es2022',
    minify: true,
    plugins: [bundleBoundaries('web')],
  };
  await build({
    ...worker,
    format: 'iife',
    entryPoints: {
      'monaco-editor.worker': 'monaco-editor/esm/vs/editor/editor.worker.js',
      'ts.worker': 'packages/client/ts.worker.ts',
      'scene.worker': 'packages/client/themes/scene-worker.ts',
      'gpu.worker': 'packages/client/motion/gpu-worker.ts',
      'monaco-html.worker': 'monaco-editor/esm/vs/language/html/html.worker.js',
      'monaco-css.worker': 'monaco-editor/esm/vs/language/css/css.worker.js',
      'monaco-json.worker': 'monaco-editor/esm/vs/language/json/json.worker.js',
    },
  });
  await build({
    ...worker,
    format: 'esm',
    entryPoints: { 'pdf.worker': 'pdfjs-dist/build/pdf.worker.min.mjs' },
  });
  // The wildcard host serves only the bootstrap and worker, never a shared client chunk.
  const socket = await build({
    ...worker,
    entryPoints: ['apps/web/socket.ts'],
    write: false,
    format: 'iife',
  });
  const preview = join(out, '__conduit');
  await build({
    entryPoints: {
      bootstrap: 'apps/web/bootstrap.ts',
      'preview-worker': 'apps/web/preview-worker.ts',
    },
    outdir: preview,
    define: { SOCKET_SOURCE: JSON.stringify(socket.outputFiles[0].text) },
    bundle: true,
    platform: 'browser',
    plugins: [bundleBoundaries('web')],
    format: 'iife',
    target: 'es2022',
    minify: true,
  });
  async function document(name, policy) {
    const html = await readFile(`apps/web/${name}`, 'utf8');
    const meta = /<meta http-equiv="Content-Security-Policy" content="[^"]+">/;
    if (!meta.test(html)) throw Error('Missing document policy');
    return html.replace(meta, `<meta http-equiv="Content-Security-Policy" content="${policy}">`);
  }
  await writeFile(
    join(preview, 'bootstrap.html'),
    await document('bootstrap.html', previewBootstrapPolicy()),
  );
  const template = await document('index.html', clientPolicy());
  await writeFile(join(out, 'index.html'), template.replace('./index.tsx', '/client.js'));
  // Publish only released sections. Keep the history out of the initial client bundle.
  const markdown = await readFile('CHANGELOG.md', 'utf8');
  const changelog = markdown
    .split(/(?=^## )/m)
    .filter((section) => /^## \[v?\d+\.\d+\.\d+\]/.test(section))
    .join('');
  if (!changelog) throw Error('Missing versioned changelog');
  await writeFile(join(out, 'releases.json'), JSON.stringify({ version, changelog }));
  await copyFile('packages/assets/logo.png', join(out, 'logo.png'));
} else
  await build({
    stdin: {
      contents: `import { cloudLog } from './apps/cloud/log';
 import { runServer } from './apps/cloud/main';
 runServer(process.argv.slice(2)).catch((error)=>{ cloudLog.event('cloud.start_failed', {}, error); process.exitCode=1; });`,
      resolveDir: process.cwd(),
    },
    outfile: join(out, 'server.mjs'),
    define: { CLOUD_VERSION: JSON.stringify(version) },
    bundle: true,
    platform: 'node',
    plugins: [bundleBoundaries('cloud')],
    format: 'esm',
    target: 'node22',
    banner: {
      js: "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);",
    },
  });
