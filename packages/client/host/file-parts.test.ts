import {
  DOWNLOAD_CHUNK_BYTES,
  type DownloadChunk,
  type DownloadChunkResult,
} from '@conduit/workspace/contracts/download';
import type { FileContentDTO } from '@conduit/workspace/protocol';
import { expect, it, vi } from 'vitest';
import { createFileParts } from './file-parts';

const bytesOf = (parts: number, fill: number) =>
  Buffer.alloc(parts * DOWNLOAD_CHUNK_BYTES - 7, fill);
const partOf = (bytes: Buffer, offset: number) =>
  bytes.subarray(offset, offset + DOWNLOAD_CHUNK_BYTES).toString('base64');
const settled = () => new Promise((resolve) => setTimeout(resolve));

function setup(atOnce: unknown = 2) {
  const asked: (DownloadChunk & { answer(result: DownloadChunkResult): void; lose(): void })[] = [];
  const d = {
    read: (request: DownloadChunk) =>
      new Promise<DownloadChunkResult>((answer, lost) => {
        asked.push({ ...request, answer, lose: () => lost(Error('lost')) });
      }),
    progress: vi.fn(),
    loaded: vi.fn(),
    done: vi.fn(),
    whole: vi.fn(),
  };
  let time = 0;
  const parts = createFileParts({ ...d, now: () => time });
  parts.allow(atOnce);
  const files = new Map<string, { bytes: Buffer; version: string }>();
  function open(path: string, bytes: Buffer, version = 'v1', took = 1, auto = false) {
    parts.opens(path, auto);
    time += took;
    return arrive(path, bytes, version);
  }
  function arrive(path: string, bytes: Buffer, version = 'v1') {
    files.set(path, { bytes, version });
    const doc = { path, content: '', language: 'plaintext', truncated: false, binary: true };
    const first = { version, size: bytes.length, base64: partOf(bytes, 0) };
    return parts.take({ type: 'fileContent', doc, first });
  }
  async function answer(index = 0) {
    const [{ path, offset, answer: reply }] = asked.splice(index, 1);
    const file = files.get(path);
    if (!file) throw Error('Not opened');
    const { bytes, version } = file;
    reply({ ok: true, version, size: bytes.length, base64: partOf(bytes, offset) });
    await settled();
  }
  const shown = (): FileContentDTO[] => d.done.mock.calls.map(([message]) => message.doc);
  const pass = (ms: number) => {
    time += ms;
  };
  return { ...d, pass, parts, asked, open, arrive, answer, shown };
}

it.each([
  ['/work/a.PNG', 'image', 'image/png'],
  ['/work/a.pdf', 'pdf', 'application/pdf'],
] as const)('joins %s from parts that come in any order', async (path, field, mime) => {
  const s = setup();
  const bytes = bytesOf(4, 7);
  expect(s.open(path, bytes)).toBe(true);
  await s.answer(1);
  await s.answer(1);
  expect(s.done).not.toHaveBeenCalled();
  await s.answer();
  const [doc] = s.shown();
  expect(doc[field]).toMatchObject({
    dataUrl: `data:${mime};base64,${bytes.toString('base64')}`,
    bytes: bytes.length,
  });
  expect(s.done.mock.calls[0][0]).not.toHaveProperty('first');
  expect(s.progress).toHaveBeenCalledTimes(4);
  expect(s.whole).not.toHaveBeenCalled();
});

it('asks for no more parts at once than the machine serves, for all files together', async () => {
  const s = setup(3);
  s.open('/work/a.png', bytesOf(9, 1));
  s.open('/work/b.png', bytesOf(9, 2));
  expect(s.asked).toHaveLength(3);
  await s.answer();
  expect(s.asked).toHaveLength(3);
});

it('goes on with the file opened last', async () => {
  const s = setup();
  s.open('/work/a.png', bytesOf(6, 1));
  s.open('/work/b.png', bytesOf(3, 2));
  await s.answer();
  await s.answer();
  expect(s.asked.map(({ path }) => path)).toEqual(['/work/b.png', '/work/b.png']);
  await s.answer();
  await s.answer();
  expect(s.shown().map(({ path }) => path)).toEqual(['/work/b.png']);
  while (s.asked.length) await s.answer();
  expect(s.shown().map(({ path }) => path)).toEqual(['/work/b.png', '/work/a.png']);
});

it('goes on where it was when the file is opened again', async () => {
  const s = setup(1);
  const bytes = bytesOf(4, 1);
  s.open('/work/a.png', bytes);
  await s.answer();
  s.open('/work/a.png', bytes);
  expect(s.asked.map(({ offset }) => offset)).toEqual([2 * DOWNLOAD_CHUNK_BYTES]);
  while (s.asked.length) await s.answer();
  expect(s.shown()).toHaveLength(1);
});

it.each<[string, (s: ReturnType<typeof setup>) => void]>([
  ['lost its access', (s) => s.asked[0].answer({ ok: false, code: 'access', error: 'No' })],
  ['lost its answer', (s) => s.asked[0].lose()],
  ['came short', (s) => s.asked[0].answer({ ok: true, version: 'v1', size: 9, base64: 'AAAA' })],
  [
    'came from another version',
    (s) =>
      s.asked[0].answer({
        ok: true,
        version: 'v2',
        size: 1,
        base64: partOf(bytesOf(9, 1), DOWNLOAD_CHUNK_BYTES),
      }),
  ],
  ['changed', (s) => s.asked[0].answer({ ok: false, code: 'changed', error: 'Changed' })],
])('reads a file whole when a part of it %s', async (_, fail) => {
  const s = setup();
  s.open('/work/a.png', bytesOf(9, 1));
  fail(s);
  s.asked.shift();
  await settled();
  expect(s.whole.mock.calls).toEqual([['/work/a.png', false]]);
  await s.answer();
  expect(s.asked).toEqual([]);
  expect(s.done).not.toHaveBeenCalled();
});

it.each([
  { size: 1e15 },
  { size: -1 },
  { size: 1.5 },
  { size: 0 },
  { base64: 'AAAA' },
  { base64: 7 },
  { version: 7 },
])('does not make room for what a machine only claims: %o', (wrong) => {
  const s = setup();
  const doc = { content: '', language: 'plaintext', truncated: false, binary: true };
  const first = {
    version: 'v1',
    size: DOWNLOAD_CHUNK_BYTES * 2,
    base64: partOf(bytesOf(2, 1), 0),
  };
  s.parts.take({
    type: 'fileContent',
    doc: { ...doc, path: '/work/a.png' },
    first: { ...first, ...wrong } as typeof first,
  });
  expect(s.asked).toEqual([]);
  expect(s.whole).toHaveBeenCalledOnce();
});

it('stops for a closed tab, but not for a file whose tab is still to come', async () => {
  const s = setup(1);
  s.open('/work/a.png', bytesOf(9, 1));
  s.parts.tabs(['/work/other.md']);
  await s.answer();
  expect(s.asked).toHaveLength(1);
  s.parts.tabs(['/work/a.png']);
  s.parts.tabs([]);
  await s.answer();
  expect(s.asked).toEqual([]);
  expect(s.whole).not.toHaveBeenCalled();
});

it('gives way to a whole answer for the same file', async () => {
  const s = setup(1);
  s.open('/work/a.png', bytesOf(9, 1));
  const doc = { path: '/work/a.png', content: '', language: '', truncated: false, binary: true };
  expect(s.parts.take({ type: 'fileContent', doc })).toBe(false);
  await s.answer();
  expect(s.asked).toEqual([]);
});

it('wants parts only of images and PDFs, and only where the machine serves them', () => {
  const { parts } = setup();
  expect(['/a.png', '/a.svg', '/a.pdf', '/a.ts'].map((path) => parts.opens(path))).toEqual([
    true,
    true,
    true,
    false,
  ]);
  parts.clear();
  expect(parts.opens('/a.png')).toBe(false);
  expect(setup('8').parts.opens('/a.png')).toBe(false);
});

it('asks for fewer parts at once on a slow line, and for more when it is faster', async () => {
  const s = setup(8);
  s.open('/work/a.png', bytesOf(40, 1), 'v1', 2500);
  expect(s.asked).toHaveLength(1);
  s.pass(2500);
  await s.answer();
  expect(s.asked).toHaveLength(1);
  s.pass(500);
  await s.answer();
  expect(s.asked).toHaveLength(4);
  s.pass(400);
  await s.answer(3);
  expect(s.asked).toHaveLength(8);
  s.pass(16_000);
  await s.answer(7);
  expect(s.asked).toHaveLength(7);
  while (s.asked.length > 1) await s.answer();
  expect(s.whole).not.toHaveBeenCalled();
});

const changes = async (s: ReturnType<typeof setup>) => {
  s.asked.shift()?.answer({ ok: false, code: 'changed', error: 'Changed' });
  await settled();
};

it('reads a file that changes again and again whole until that has come once', async () => {
  const s = setup(1);
  s.open('/work/a.png', bytesOf(3, 1), 'v1', 1, true);
  s.parts.opens('/work/a.png', true);
  await changes(s);
  expect(s.whole.mock.calls).toEqual([['/work/a.png', true]]);
  // The app hears of the change as well, and reads again by itself.
  expect(s.parts.opens('/work/a.png', true)).toBe(false);
  expect(s.arrive('/work/a.png', bytesOf(3, 2), 'v2')).toBe(true);
  expect(s.asked).toEqual([]);
  const doc = { path: '/work/a.png', content: '', language: '', truncated: false, binary: true };
  expect(s.parts.take({ type: 'fileContent', doc })).toBe(false);
  expect(s.parts.opens('/work/a.png', true)).toBe(true);
});

it('reads a file whole when a newer one of it starts before the last has come', () => {
  const s = setup(1);
  s.open('/work/a.png', bytesOf(3, 1), 'v1', 1, true);
  s.open('/work/a.png', bytesOf(3, 2), 'v2', 1, true);
  expect(s.whole.mock.calls).toEqual([['/work/a.png', true]]);
});

it('goes on with a newer picture of an open file while another agent is shown', async () => {
  const s = setup(1);
  s.parts.tabs(['/work/a.png']);
  s.open('/work/a.png', bytesOf(3, 1), 'v2', 1, true);
  s.parts.tabs([]);
  await s.answer();
  await s.answer();
  expect(s.shown()).toHaveLength(1);
});

it('goes on with a newer picture also when the agent is changed before its first part', async () => {
  const s = setup(1);
  s.parts.tabs(['/work/a.png']);
  s.parts.opens('/work/a.png', true);
  s.parts.tabs([]);
  s.arrive('/work/a.png', bytesOf(2, 1), 'v2');
  await s.answer();
  expect(s.shown()).toHaveLength(1);
});

it('opens a file afresh whose tab was closed before the machine answered', async () => {
  const s = setup(8);
  s.parts.tabs(['/work/a.png']);
  s.parts.opens('/work/a.png');
  s.parts.tabs([]);
  s.pass(60_000);
  s.open('/work/a.png', bytesOf(40, 1), 'v1', 50, true);
  expect(s.asked).toHaveLength(8);
  s.open('/work/click.png', bytesOf(40, 2));
  await s.answer();
  expect(s.asked.at(-1)?.path).toBe('/work/click.png');
});

it('leaves a clicked file whose tab is closed before its first part, until it is opened again', async () => {
  const s = setup(1);
  s.parts.opens('/work/a.png');
  s.parts.tabs(['/work/a.png']);
  s.parts.tabs([]);
  expect(s.arrive('/work/a.png', bytesOf(3, 1))).toBe(true);
  expect(s.asked).toEqual([]);
  expect(s.done).not.toHaveBeenCalled();
  s.open('/work/a.png', bytesOf(3, 1));
  expect(s.asked).toHaveLength(1);
});

it('brings a clicked file before one the app reads again, also when that comes later', async () => {
  const s = setup(1);
  s.open('/work/click.png', bytesOf(4, 1));
  s.open('/work/again.png', bytesOf(4, 2), 'v1', 1, true);
  while (s.asked.length) await s.answer();
  expect(s.shown().map(({ path }) => path)).toEqual(['/work/click.png', '/work/again.png']);
});

it('keeps the parts that are on their way when the file is opened again', async () => {
  const s = setup(2);
  s.open('/work/a.png', bytesOf(3, 1), 'v1', 1, true);
  expect(s.asked).toHaveLength(2);
  s.open('/work/a.png', bytesOf(3, 1));
  expect(s.asked).toHaveLength(2);
  await s.answer();
  await s.answer();
  expect(s.shown()).toHaveLength(1);
});

it('does not take a long way for a slow line', async () => {
  const s = setup(8);
  s.open('/work/far.png', bytesOf(40, 1), 'v1', 1300);
  expect(s.asked).toHaveLength(2);
  s.pass(1300);
  await s.answer();
  await s.answer();
  expect(s.asked.length).toBeGreaterThan(2);
  const slow = setup(8);
  slow.open('/work/slow.png', bytesOf(40, 1), 'v1', 2400);
  expect(slow.asked).toHaveLength(1);
});

it('asks for no more parts at once than this app knows', () => {
  const s = setup(500);
  s.open('/work/a.png', bytesOf(40, 1));
  expect(s.asked).toHaveLength(8);
});

it('keeps a newer picture that is on its way when the file is clicked and another agent is shown', async () => {
  const s = setup(1);
  s.parts.tabs(['/work/a.png']);
  s.open('/work/a.png', bytesOf(3, 1), 'v2', 1, true);
  s.parts.opens('/work/a.png');
  s.parts.tabs([]);
  s.arrive('/work/a.png', bytesOf(3, 1), 'v2');
  while (s.asked.length) await s.answer();
  expect(s.shown()).toHaveLength(1);
});

it('says how many bytes of a file are here as its parts come, and takes it back after', async () => {
  const s = setup();
  const bytes = bytesOf(3, 7);
  const size = bytes.length;
  const said = () => s.loaded.mock.calls.map(([, now]) => now);
  s.open('/work/a.png', bytes);
  expect(said().at(-1)).toEqual({ loaded: DOWNLOAD_CHUNK_BYTES, size });
  // The last part, which is shorter, comes before the middle one.
  await s.answer(1);
  expect(said().at(-1)).toEqual({ loaded: size - DOWNLOAD_CHUNK_BYTES, size });
  await s.answer();
  expect(said().at(-1)).toBeNull();
});

it('takes the bytes back when a tab closes or the line is gone', () => {
  const s = setup();
  s.parts.tabs(['/work/a.png', '/work/b.png']);
  s.open('/work/a.png', bytesOf(3, 7));
  s.open('/work/b.png', bytesOf(3, 7));
  s.parts.tabs(['/work/b.png']);
  expect(s.loaded.mock.lastCall).toEqual(['/work/a.png', null]);
  s.parts.clear();
  expect(s.loaded.mock.lastCall).toEqual(['/work/b.png', null]);
});
