import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  AGAIN_MS,
  createSessionsReturn,
  OUTLIVED_MS,
  type ReturnDeps,
  SETTLE_MS,
  START_MS,
} from './sessions-return';

const LOST = { reason: 'lost', cause: 'holder_lost' } as const;
let dir: string;
let open: { dispose(): void }[];

beforeEach(() => {
  vi.useFakeTimers();
  dir = mkdtempSync(join(tmpdir(), 'sessions-return-'));
  open = [];
});
afterEach(() => {
  for (const engine of open) engine.dispose();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

/** An engine of its own over the same file, as after a crash. */
function engine(deps: Partial<ReturnDeps> = {}) {
  const starts: string[] = [];
  const state = { enabled: true, stopping: false };
  const back = createSessionsReturn({
    file: join(dir, 'sessions-return.json'),
    enabled: () => state.enabled,
    canReturn: () => true,
    first: (ids) => ids[0] as string,
    start: async (id) => {
      starts.push(id);
      back.running(id, false);
    },
    stopping: () => state.stopping,
    stopped: [],
    saveFailed: vi.fn(),
    startFailed: vi.fn(),
    ...deps,
  });
  open.push(back);
  return { ...back, starts, state };
}
function die(e: { dispose(): void }) {
  e.dispose();
  return engine();
}
const settle = () => vi.advanceTimersByTimeAsync(SETTLE_MS);

it('starts what was lost while it runs, and not into a computer that shuts down', async () => {
  const e = engine();
  e.ready();
  expect(e.exit('a', LOST)).toBe(true);
  await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
  expect(e.starts).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(e.starts).toEqual(['a']);
});

it('starts one after another, whichever is first at that moment', async () => {
  const up: Record<string, () => void> = {};
  const starts: string[] = [];
  let first = 'b';
  const e = engine({
    first: (ids) => (ids.includes(first) ? first : (ids[0] as string)),
    start: (id) =>
      new Promise<void>((resolve) => {
        starts.push(id);
        up[id] = resolve;
      }),
  });
  e.ready();
  for (const id of ['a', 'b', 'c']) e.exit(id, LOST);
  await settle();
  expect(starts).toEqual(['b']);
  first = 'c';
  up.b?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(starts).toEqual(['b', 'c']);
  await vi.advanceTimersByTimeAsync(START_MS);
  expect(starts).toEqual(['b', 'c', 'a']);
});

it('goes on when one cannot start', async () => {
  const starts: string[] = [];
  const e = engine({
    start: async (id) => {
      starts.push(id);
      throw new Error('no');
    },
  });
  e.ready();
  e.exit('a', LOST);
  e.exit('b', LOST);
  await settle();
  expect(starts).toEqual(['a', 'b']);
});

it.each([
  { reason: 'killed' } as const,
  { reason: 'exited' } as const,
  { reason: 'killed', cause: 'signaled' } as const,
])('leaves alone what ended with $reason $cause', async (end) => {
  const e = engine();
  e.holder('h1');
  e.ready();
  expect(e.exit('a', end)).toBe(false);
  await vi.advanceTimersByTimeAsync(OUTLIVED_MS + SETTLE_MS);
  expect(e.starts).toEqual([]);
  const next = die(e);
  next.holder('h2');
  next.ready();
  await settle();
  expect(next.starts).toEqual([]);
});

it.each([
  { reason: 'lost' } as const,
  { reason: 'killed', cause: 'stopped_by_restart' } as const,
  { reason: 'killed', cause: 'host_shutdown' } as const,
  { reason: 'killed', cause: 'server_stop' } as const,
])('brings back what ended with $reason $cause', async (end) => {
  const e = engine();
  e.ready();
  expect(e.exit('a', end)).toBe(true);
  await settle();
  expect(e.starts).toEqual(['a']);
});

it('brings back what seemed to quit by itself right before the computer went down', async () => {
  const before = engine();
  before.holder('h1');
  before.ready();
  before.exit('asked to end', { reason: 'exited' });
  before.exit('signalled', { reason: 'killed', cause: 'signaled' });
  before.exit('stopped by a person', { reason: 'killed' });
  const e = die(before);
  e.holder('h2');
  e.ready();
  await settle();
  expect(e.starts).toEqual(['asked to end', 'signalled']);
});

it('brings back what ended while no engine ran, once it sees another holder', async () => {
  const before = engine();
  before.holder('h1');
  const e = die(before);
  e.exit('a', { reason: 'exited' });
  e.ready();
  e.holder('h2');
  await settle();
  expect(e.starts).toEqual(['a']);
});

it('leaves what quit by itself right before only the engine went down', async () => {
  const before = engine();
  before.holder('h1');
  before.exit('a', { reason: 'exited' });
  const e = die(before);
  e.holder('h1');
  e.ready();
  await settle();
  const later = die(e);
  later.holder('h2');
  later.ready();
  await settle();
  expect([...e.starts, ...later.starts]).toEqual([]);
});

it('keeps the rest when the engine goes down halfway, and not the one that was starting', async () => {
  const starts: string[] = [];
  const before = engine({
    start: (id) => {
      starts.push(id);
      return new Promise(() => {});
    },
  });
  before.ready();
  before.exit('a', LOST);
  before.exit('b', LOST);
  await settle();
  expect(starts).toEqual(['a']);
  const e = die(before);
  e.exit('a', { reason: 'lost' });
  e.ready();
  await settle();
  expect(e.starts).toEqual(['b']);
});

it('waits for a person when one is lost again within 15 minutes, also after a restart', async () => {
  const before = engine();
  before.ready();
  before.exit('a', LOST);
  await settle();
  await vi.advanceTimersByTimeAsync(AGAIN_MS - 1);
  const e = die(before);
  e.ready();
  expect(e.exit('a', LOST)).toBe(false);
  await settle();
  expect(e.starts).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(e.exit('a', LOST)).toBe(true);
});

it('brings one back again that a person has started since', async () => {
  const e = engine();
  e.ready();
  e.exit('a', LOST);
  await settle();
  e.exit('a', LOST);
  e.running('a', false);
  expect(e.exit('a', LOST)).toBe(true);
});

it('finding it alive after an engine restart is no start by a person', async () => {
  const before = engine();
  before.ready();
  before.exit('a', LOST);
  await settle();
  const e = die(before);
  e.running('a', true);
  expect(e.exit('a', LOST)).toBe(false);
});

it.each([
  ['closed', (e: ReturnType<typeof engine>) => e.closed('a')],
  ['started', (e: ReturnType<typeof engine>) => e.running('a', false)],
])('does not start one that a person has %s meanwhile', async (_, act) => {
  const e = engine();
  e.ready();
  e.exit('a', LOST);
  act(e);
  await settle();
  expect(e.starts).toEqual([]);
});

it('forgets all of them when it is switched off, so switching it on starts nothing old', async () => {
  const e = engine();
  e.ready();
  e.exit('a', LOST);
  e.state.enabled = false;
  expect(e.exit('b', LOST)).toBe(false);
  await settle();
  e.state.enabled = true;
  const next = die(e);
  next.ready();
  await settle();
  expect([...e.starts, ...next.starts]).toEqual([]);
});

it('starts nothing in an engine that stops, and the next one does', async () => {
  const before = engine();
  before.ready();
  before.exit('a', LOST);
  before.state.stopping = true;
  await settle();
  expect(before.starts).toEqual([]);
  const e = die(before);
  e.ready();
  await settle();
  expect(e.starts).toEqual(['a']);
});

it('leaves what was stopped together, until it runs again', async () => {
  const before = engine();
  before.exit('waiting', LOST);
  before.dispose();
  const e = engine({ stopped: ['waiting', 'a'] });
  expect(e.exit('a', { reason: 'lost' })).toBe(false);
  e.ready();
  await settle();
  expect(e.starts).toEqual([]);
  e.running('a', false);
  expect(e.exit('a', LOST)).toBe(true);
});

it('does not overwrite the file of a newer version', () => {
  const file = join(dir, 'sessions-return.json');
  writeFileSync(file, '{"version":99}');
  const e = engine();
  e.exit('a', LOST);
  expect(readFileSync(file, 'utf8')).toBe('{"version":99}');
});
