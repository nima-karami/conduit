import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { beforeAll, expect, it } from 'vitest';
import { buildBrowserClient } from '../../tools/build/browser-client.mjs';

const ROOT = join(__dirname, '../..');
const LIMIT_KB = 400;
type Client = Awaited<ReturnType<typeof buildBrowserClient>>;
let web: Client['metafile'];
let files: Client['files'];

beforeAll(async () => {
  const client = await buildBrowserClient({
    version: '0.0.0',
    out: 'out',
    absWorkingDir: ROOT,
    logLevel: 'error',
  });
  web = client.metafile;
  files = client.files;
}, 60_000);

/** The scripts a browser has to have before it draws anything. */
function firstLoad(): string[] {
  const entry = Object.keys(web.outputs).find((path) => basename(path) === 'client.js');
  if (!entry) throw new Error('the client has no entry');
  // The start screen's script runs before the page draws anything that moves.
  const start = Object.keys(web.outputs).find((path) => basename(path) === 'start.js');
  if (!start) throw new Error('the client has no start script');
  const found = new Set([entry, start]);
  for (const path of found)
    for (const { path: next, kind } of web.outputs[path].imports)
      if (kind === 'import-statement') found.add(next);
  return [...found];
}
function heaviest(): string {
  const files = new Map<string, number>();
  for (const path of firstLoad())
    for (const [file, { bytesInOutput }] of Object.entries(web.outputs[path].inputs))
      files.set(file, (files.get(file) ?? 0) + bytesInOutput);

  const sizes = new Map<string, number>();
  for (const [file, bytes] of files) {
    const library = file.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[0];
    const name = library ?? file.split('/').slice(0, 3).join('/');
    sizes.set(name, (sizes.get(name) ?? 0) + bytes);
  }
  const largest = (entries: Map<string, number>) =>
    [...entries]
      .sort(([, a], [, b]) => b - a)
      .slice(0, 12)
      .map(([name, bytes]) => `${(bytes / 1000).toFixed(1)} kB ${name}`)
      .join('\n');
  return `Largest files (minified):\n${largest(files)}\nLargest folders (minified):\n${largest(sizes)}`;
}

// see docs/plans/2026-12-22-one-network.plan.md T2.3
it(`the first load has less than ${LIMIT_KB} kB of compressed scripts`, () => {
  const sizes = new Map(files.map((f) => [basename(f.path), gzipSync(f.contents).length]));
  const total = firstLoad().reduce((sum, path) => sum + (sizes.get(basename(path)) ?? 0), 0);
  expect(total / 1000, heaviest()).toBeLessThan(LIMIT_KB);
});

it.each(['monaco-editor', 'pdfjs-dist', 'mermaid', '@xterm/xterm', '@xyflow/react', 'mqtt'])(
  '%s comes when it is first used',
  (library) => {
    const early = firstLoad().filter((path) =>
      Object.entries(web.outputs[path].inputs).some(
        ([file, { bytesInOutput }]) =>
          file.includes(`node_modules/${library}/`) && bytesInOutput > 0,
      ),
    );
    expect(early).toEqual([]);
  },
);

it('the encryption code comes with the connection, not before it', () => {
  const early = firstLoad().flatMap((path) =>
    Object.entries(web.outputs[path].inputs).flatMap(([file, { bytesInOutput }]) =>
      /node_modules\/jose\/.*\/jwe/.test(file) && bytesInOutput > 0 ? [file] : [],
    ),
  );
  expect(early, 'import from jose by the paths its package.json exports').toEqual([]);
});

/** `import { z }` holds on to the whole of zod with all its translations, 68 kB compressed. */
it('no file of the browser client imports { z } from zod', () => {
  const offenders = Object.keys(web.inputs).filter(
    (file) =>
      !file.includes('node_modules/') &&
      /^import (?!type)[^;]*\{[^}]*\bz\b[^}]*\}\s*from 'zod'/m.test(
        readFileSync(join(ROOT, file), 'utf8'),
      ),
  );
  expect(offenders, "write `import * as z from 'zod'` in these").toEqual([]);
});

it('no translation of zod ships to a browser', () => {
  const shipped = Object.values(web.outputs).flatMap(({ inputs }) =>
    Object.entries(inputs).flatMap(([file, { bytesInOutput }]) =>
      file.includes('node_modules/zod/') && file.includes('/locales/') && bytesInOutput > 0
        ? [file.replace(/^.*\/locales\//, '')]
        : [],
    ),
  );
  expect(new Set(shipped)).toEqual(new Set(['en.js']));
});

it('the browser uses the small Zod build throughout, and starts without schema generation', () => {
  const classic = Object.values(web.outputs).flatMap(({ inputs }) =>
    Object.entries(inputs).flatMap(([file, { bytesInOutput }]) =>
      file.includes('/zod/v4/classic/') && bytesInOutput > 0 ? [file] : [],
    ),
  );
  const generation = firstLoad().flatMap((path) =>
    Object.entries(web.outputs[path].inputs).flatMap(([file, { bytesInOutput }]) =>
      /\/zod\/v4\/core\/(?:json-schema-processors|to-json-schema)\.js$/.test(file) &&
      bytesInOutput > 0
        ? [file]
        : [],
    ),
  );
  expect(
    [...new Set([...classic, ...generation])],
    "Use '@conduit/protocol/zod-mini' in browser schemas. Even a late Classic import can bring about 16 kB back into the first load.",
  ).toEqual([]);
});
