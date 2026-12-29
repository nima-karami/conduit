import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createSessionLifecycle } from './lifecycle';

const heard = vi.hoisted(() => {
  const set = () => new Set<() => void>();
  return {
    event: set(),
    state: set(),
    access: set(),
    refuse: false,
    closed: 0,
    closing: async () => {},
  };
});
vi.mock('./host', () => {
  const on = (listeners: Set<() => void>) => (listener: () => void) => {
    // The view of the networks is made last.
    if (heard.refuse && listeners === heard.event && listeners.size) throw Error('No');
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return {
    createSessionHost: () => ({
      peer: { onEvent: on(heard.event), onState: on(heard.state), state: () => 'connecting' },
      access: { onChanged: on(heard.access) },
      close: async () => {
        heard.closed++;
        await heard.closing();
      },
    }),
  };
});

type Deps = Parameters<typeof createSessionLifecycle>[0];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'lifecycle-close-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  let connection: object | null = null;
  let member: string | null = null;
  let changed = () => {};
  const identity = {
    connection: () => connection,
    member: () => member,
    onChange(listener: () => void) {
      changed = listener;
      return () => {};
    },
  };
  const deps = {
    dir,
    projects: () => ({ list: [], complete: true }),
    spacesChanged: () => {},
    claimProject: () => {},
    renameProject: () => {},
    removeProject: () => {},
    agentWork: { deliver: vi.fn() } as unknown as Deps['agentWork'],
    tasksChanged: vi.fn(),
    warn: vi.fn(),
    peopleUnsaved: vi.fn(),
    notCleared: vi.fn(),
    notOpened: vi.fn(),
  } satisfies Partial<Deps>;
  return {
    deps,
    /** Without `online` the Cloud hasn't confirmed the membership yet. */
    be(next: string | null, online = false) {
      member = next;
      connection = online
        ? {
            keys: { id: next },
            owner: randomUUID(),
            signal: new AbortController().signal,
            cloud: { call: async () => ({ ok: false, error: 'cloud_unreachable' }) },
          }
        : null;
      changed();
    },
    start() {
      const life = createSessionLifecycle({ ...deps, identity } as unknown as Deps);
      onTestFinished(() => life.close());
      return life;
    },
    /** A store with one letter that still waits. */
    letter(name: string) {
      const folder = join(dir, 'sessions', name);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const file = join(folder, 'activity.sqlite');
      writeFileSync(file, '', { mode: 0o600 });
      const db = new DatabaseSync(file);
      db.exec(
        "CREATE TABLE engine_sent(id TEXT PRIMARY KEY,machine TEXT,digest TEXT,call TEXT,answer TEXT,expires INTEGER); INSERT INTO engine_sent(call) VALUES('What it wrote')",
      );
      db.close();
      return () => readFileSync(file).includes('What it wrote');
    },
    folder: join(dir, 'sessions'),
  };
}
const sizes = () => [heard.event.size, heard.state.size, heard.access.size];

it('letters go with the membership, also when the Cloud never answered, and a stray file harms nothing', async () => {
  const { deps, be, start, letter, folder } = setup();
  const [mine, former, broken] = [randomUUID(), randomUUID(), randomUUID()];
  const here = letter(mine);
  const before = letter(former);
  const foreign = letter('notes');
  letter(broken);
  writeFileSync(join(folder, broken, 'activity.sqlite'), 'not a database, and long enough to tell');
  writeFileSync(join(folder, '.DS_Store'), '');
  mkdirSync(join(folder, randomUUID()), { mode: 0o700 });
  be(mine);
  start();
  await vi.waitFor(() => expect(before()).toBe(false));
  expect([here(), foreign()]).toEqual([true, true]);
  expect(existsSync(join(folder, broken, 'activity.sqlite'))).toBe(false);
  expect(deps.notCleared).not.toHaveBeenCalled();
  be(mine, true);
  await vi.waitFor(() => expect(sizes()).toEqual([3, 3, 2]));
  expect(here()).toBe(true);
  be(null);
  await vi.waitFor(() => expect(here()).toBe(false));
  expect(foreign()).toBe(true);
  expect(deps.warn).not.toHaveBeenCalled();
  expect(deps.notOpened).not.toHaveBeenCalled();
});

it('what is written while the connection closes is cleared too', async () => {
  const { deps, be, start, letter } = setup();
  const machine = randomUUID();
  start();
  be(machine, true);
  await vi.waitFor(() => expect(sizes()).toEqual([3, 3, 2]));
  let left: (() => boolean) | undefined;
  heard.closing = async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    left = letter(machine);
  };
  onTestFinished(() => {
    heard.closing = async () => {};
  });
  be(null);
  await vi.waitFor(() => expect(left?.()).toBe(false));
  expect(deps.notCleared).not.toHaveBeenCalled();
});

it('a store that was busy is cleared at the next change', async () => {
  const { deps, be, start, letter, folder } = setup();
  const [former, next] = [randomUUID(), randomUUID()];
  const left = letter(former);
  const busy = new DatabaseSync(join(folder, former, 'activity.sqlite'));
  onTestFinished(() => busy.close());
  busy.exec('BEGIN IMMEDIATE');
  be(next);
  start();
  await vi.waitFor(() => expect(deps.notCleared).toHaveBeenCalledOnce(), 10_000);
  busy.exec('ROLLBACK');
  be(next);
  await vi.waitFor(() => expect(left()).toBe(false));
}, 20_000);

it('a leave waits for a connection that is still closing after it could not be set up', async () => {
  const { deps, be, start, letter } = setup();
  const machine = randomUUID();
  start();
  heard.refuse = true;
  let left: (() => boolean) | undefined;
  heard.closing = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    be(null);
    await new Promise((resolve) => setTimeout(resolve, 100));
    left = letter(machine);
  };
  onTestFinished(() => {
    heard.refuse = false;
    heard.closing = async () => {};
  });
  be(machine, true);
  await vi.waitFor(() => expect(left?.()).toBe(false));
  expect(deps.notCleared).not.toHaveBeenCalled();
});

it('a start while signed out clears what a membership left behind', async () => {
  const { start, letter } = setup();
  const left = letter(randomUUID());
  start();
  await vi.waitFor(() => expect(left()).toBe(false));
});

it('a connection that could not be set up leaves nothing open, and the next one works', async () => {
  const { deps, be, start } = setup();
  start();
  heard.refuse = true;
  onTestFinished(() => {
    heard.refuse = false;
  });
  const closed = heard.closed;
  be(randomUUID(), true);
  await vi.waitFor(() => expect(deps.notOpened).toHaveBeenCalledOnce());
  expect(sizes()).toEqual([0, 0, 0]);
  expect(heard.closed).toBe(closed + 1);
  heard.refuse = false;
  be(randomUUID(), true);
  await vi.waitFor(() => expect(sizes()).toEqual([3, 3, 2]));
});

it('listens to nothing of a connection that has ended', async () => {
  const { be, start } = setup();
  start();
  be(randomUUID(), true);
  // The view of the networks, whoever follows it, and the agents' letters all hear of events.
  // The view, the letters and whoever asks if the Cloud is there hear of the connection.
  await vi.waitFor(() => expect(sizes()).toEqual([3, 3, 2]));
  be(null);
  await vi.waitFor(() => expect(sizes()).toEqual([0, 0, 0]));
});
