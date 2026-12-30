import { spawn } from 'node:child_process';
import { copyFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { catalogue } from './checks/components.mjs';

export function availablePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    const host = '127.0.0.1';
    probe.once('error', (error) => {
      if (error.code !== 'EADDRINUSE') {
        reject(error);
        return;
      }
      probe.once('error', reject);
      probe.listen(0, host);
    });
    probe.once('listening', () => {
      const { port } = probe.address();
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
    probe.listen(6006, host);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  if (mode !== 'dev' && mode !== 'build') throw new Error('Expected dev or build');
  const cwd = fileURLToPath(new URL('.', import.meta.url));
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const outdir = fileURLToPath(new URL('./out/workers/', import.meta.url));
  const workers = {
    absWorkingDir: repo,
    bundle: true,
    metafile: true,
    target: 'es2022',
    platform: 'browser',
    outdir,
  };
  const builds = await Promise.all([
    build({
      ...workers,
      format: 'iife',
      entryPoints: {
        'monaco-editor.worker': 'monaco-editor/esm/vs/editor/editor.worker.js',
        'monaco-html.worker': 'monaco-editor/esm/vs/language/html/html.worker.js',
        'monaco-css.worker': 'monaco-editor/esm/vs/language/css/css.worker.js',
        'monaco-json.worker': 'monaco-editor/esm/vs/language/json/json.worker.js',
        'ts.worker': 'packages/client/ts.worker.ts',
        'scene.worker': 'packages/client/themes/scene-worker.ts',
        'scene-check': 'tools/storybook/checks/scene-check.ts',
        'gpu.worker': 'packages/client/motion/gpu-worker.ts',
      },
    }),
    build({
      ...workers,
      format: 'esm',
      entryPoints: { 'pdf.worker': 'pdfjs-dist/build/pdf.worker.min.mjs' },
    }),
    // Built only for its list of imports: the code that builds and renders the stories.
    build({
      absWorkingDir: repo,
      bundle: true,
      metafile: true,
      write: false,
      outdir,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      logLevel: 'error',
      entryPoints: [
        'tools/storybook/main.ts',
        'tools/storybook/run.mjs',
        'tools/storybook/checks/render.mjs',
      ],
    }),
  ]);
  const icons = [
    ['packages/assets/logo.png', 'logo.png'],
    ['apps/desktop/assets/logo-dev.png', 'logo-dev.png'],
  ];
  // The runners that render stories install nothing, so axe travels in the built site.
  const copies = [...icons, ['tools/storybook/node_modules/axe-core/axe.min.js', 'axe.min.js']];
  if (mode === 'build') {
    const privateIds = catalogue(repo)
      .filter(({ exported }) => !exported)
      .map(({ id }) => id);
    writeFileSync(
      new URL('./out/workers/private-components.json', import.meta.url),
      JSON.stringify(privateIds),
    );
  }
  const inputs = [
    ...builds.flatMap(({ metafile }) => Object.keys(metafile.inputs)),
    ...icons.map(([source]) => source),
  ];
  writeFileSync(
    new URL('./out/build-inputs.json', import.meta.url),
    JSON.stringify(inputs.filter((file) => !file.includes('node_modules/')).sort()),
  );
  for (const [source, name] of copies) {
    copyFileSync(
      new URL(`../../${source}`, import.meta.url),
      new URL(`./out/workers/${name}`, import.meta.url),
    );
  }

  const args =
    mode === 'build'
      ? ['--output-dir', 'out/site']
      : ['--host', '127.0.0.1', '--port', String(await availablePort()), '--ci'];
  const cli = fileURLToPath(
    new URL('./node_modules/storybook/dist/bin/dispatcher.js', import.meta.url),
  );
  const child = spawn(process.execPath, [cli, mode, '-c', '.', ...args], { cwd, stdio: 'inherit' });
  const signalHandlers = new Map();
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const forward = () => child.kill(signal);
    signalHandlers.set(signal, forward);
    process.on(signal, forward);
  }
  child.once('exit', (code) => {
    for (const [signal, handler] of signalHandlers) process.off(signal, handler);
    process.exitCode = code ?? 1;
  });
}
