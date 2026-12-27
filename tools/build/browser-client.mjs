import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import { bundleBoundaries } from './bundle-boundaries.mjs';

/**
 * Splitting works by file, and one file names all 6000 icons: code that needs a few would bring
 * them all as soon as other code needs every one. So that other code gets files of its own.
 */
const everyIconApart = {
  name: 'every-icon-apart',
  setup(build) {
    const namespace = 'every-icon';
    build.onResolve({ filter: /^lucide-react$/ }, async ({ kind, pluginData, path, ...from }) => {
      if (kind !== 'dynamic-import' || pluginData === namespace) return;
      const found = await build.resolve(path, { ...from, kind, pluginData: namespace });
      return found.errors.length ? found : { path: found.path, namespace };
    });
    build.onResolve({ filter: /^\./, namespace }, ({ path, resolveDir }) => ({
      path: join(resolveDir, path),
      namespace,
    }));
    build.onLoad({ filter: /./, namespace }, async ({ path }) => ({
      contents: await readFile(path, 'utf8'),
      resolveDir: dirname(path),
    }));
  },
};

/** Keeps the stylesheets `keep` names; the others count as empty. */
const onlyStyles = (keep) => ({
  name: 'only-styles',
  setup(build) {
    build.onLoad({ filter: /\.css$/ }, ({ path }) =>
      keep(path.replaceAll('\\', '/')) ? undefined : { contents: '', loader: 'css' },
    );
  },
});
const fromLibrary = (path) => path.includes('/node_modules/');

const common = (version) => ({
  entryPoints: { client: 'apps/web/index.tsx' },
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  jsx: 'automatic',
  define: { CONDUIT_VERSION: JSON.stringify(version), 'process.env.NODE_ENV': '"production"' },
  loader: { '.ttf': 'file', '.woff': 'file', '.woff2': 'file' },
  minify: true,
  legalComments: 'linked',
  metafile: true,
  write: false,
});

/**
 * The start screen's two scripts, in memory: each is one file of its own, run before the app's.
 */
export function buildStartScripts({ version, out, ...more }) {
  return build({
    ...common(version),
    ...more,
    entryPoints: {
      start: 'packages/client/start/start-screen.ts',
      'start-worker': 'packages/client/start/start-worker.ts',
    },
    outdir: out,
    format: 'iife',
    plugins: [bundleBoundaries('web')],
  });
}

/**
 * The client a browser downloads, in memory. A split build ties no stylesheet to the code it
 * downloads later, so styles are built whole and in two: Conduit's own come with the page, and the
 * libraries' come with the first view that needs them (packages/client/host/browser-app.ts).
 * The first load has a limit: test/repository/browser-first-load.test.ts.
 */
export async function buildBrowserClient({ version, out, ...more }) {
  const styles = async (name, keep) => {
    const { outputFiles } = await build({
      ...common(version),
      ...more,
      outdir: out,
      plugins: [onlyStyles(keep)],
    });
    return outputFiles
      .filter(({ path }) => !/\.(js|txt)$/.test(path))
      .map((file) =>
        file.path.endsWith('client.css')
          ? { path: join(dirname(file.path), name), contents: file.contents }
          : file,
      );
  };
  const [code, own, libraries, start] = await Promise.all([
    build({
      ...common(version),
      ...more,
      outdir: out,
      splitting: true,
      chunkNames: 'chunks/[name]-[hash]',
      plugins: [everyIconApart, onlyStyles(() => false), bundleBoundaries('web')],
    }),
    styles('client.css', (path) => !fromLibrary(path)),
    styles('libraries.css', fromLibrary),
    buildStartScripts({ version, out, ...more }),
  ]);
  const scripts = code.outputFiles.filter(({ path }) => !path.endsWith('.css'));
  const { inputs, outputs } = code.metafile;
  return {
    files: [...scripts, ...start.outputFiles, ...own, ...libraries],
    metafile: {
      inputs: { ...inputs, ...start.metafile.inputs },
      outputs: { ...outputs, ...start.metafile.outputs },
    },
  };
}

/** The libraries' stylesheet and its fonts alone, for `npm run dev:web`: Vite serves the rest. */
export function buildLibraryStyles({ version, out }) {
  return build({
    ...common(version),
    outdir: out,
    minify: false,
    write: true,
    entryNames: 'libraries',
    plugins: [onlyStyles(fromLibrary)],
    logLevel: 'error',
  });
}
