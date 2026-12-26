import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AccessSnapshot } from '@conduit/protocol/network/access';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createDepartures, type StartedSession } from './departures';

it('treats a different home network as a new baseline, even when none of the old members are in it', () => {
  using db = new DatabaseSync(':memory:');
  const owner = randomUUID();
  const guest = randomUUID();
  const oldHome = randomUUID();
  const newHome = randomUUID();
  const replacement = randomUUID();
  const state = createDepartures(
    db,
    () => [
      { id: 'old-guest-agent', name: 'Old agent', starter: guest, running: true },
      { id: 'new-guest-agent', name: 'New agent', starter: replacement, running: true },
    ],
    async () => {},
    () => {},
  );
  const base = {
    iss: 'http://127.0.0.1',
    engine: randomUUID(),
    owner,
    grants: [],
    spaces: [],
    ownDevices: [],
    revokedDevices: [],
    issuedAt: 1,
  };
  const snapshot = (revision: number, network: string, people: string[]): AccessSnapshot => ({
    ...base,
    revision,
    ownerMembers: { network, people },
  });
  state.accepted(snapshot(1, oldHome, [owner, guest]));
  state.accepted(snapshot(2, newHome, [owner, replacement]));
  expect(state.requests()).toEqual([]);
  expect(state.limits(guest, 'old-guest-agent')).toBeUndefined();
  state.accepted(snapshot(3, newHome, [owner]));
  expect(state.requests()).toMatchObject([{ sessions: [{ id: 'new-guest-agent' }] }]);
});

function aDeparture(
  db: DatabaseSync,
  list: () => StartedSession[],
  stop: (id: string) => Promise<void>,
) {
  const state = createDepartures(db, list, stop, () => {});
  const network = randomUUID();
  const owner = randomUUID();
  const base: AccessSnapshot = {
    iss: 'http://127.0.0.1',
    engine: randomUUID(),
    owner,
    grants: [],
    spaces: [],
    ownDevices: [],
    revokedDevices: [],
    issuedAt: 1,
    revision: 1,
    ownerMembers: { network, people: [owner, starter] },
  };
  state.accepted(base);
  state.accepted({ ...base, revision: 2, ownerMembers: { network, people: [owner] } });
  return state;
}
const starter = randomUUID();
const agent = (id: string): StartedSession => ({ id, name: id, starter, running: true });

it('never stops a relaunched agent for the same departure', async () => {
  using db = new DatabaseSync(':memory:');
  const row = agent('first');
  const stop = vi.fn(async () => {
    row.running = false;
  });
  const state = aDeparture(db, () => [row], stop);
  expect(state.decide(state.requests()[0].id, 'Stop')).toBe(true);
  state.resumeStops();
  await vi.waitFor(() => expect(row.running).toBe(false));
  await Promise.resolve();
  row.running = true;
  state.resumeStops();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(row.running).toBe(true);
  expect(state.requests()).toEqual([]);
  expect(state.limits(starter, row.id)).toBeDefined();
  state.close();
});

it('remembers Keep independently of the request record when the engine restarts', () => {
  using db = new DatabaseSync(':memory:');
  const row = agent('first');
  const stop = vi.fn(async () => {});
  const state = aDeparture(db, () => [row], stop);
  expect(state.decide(state.requests()[0].id, 'Keep')).toBe(true);
  state.close();
  // Reconstruct the store with no request queue or answered records in memory.
  const restored = createDepartures(
    db,
    () => [row],
    stop,
    () => {},
  );
  expect(restored.requests()).toEqual([]);
  restored.resumeStops();
  expect(stop).not.toHaveBeenCalled();
  restored.close();
});

it('finishes only the remaining stops after the engine is interrupted halfway', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'conduit-departures-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'activity.sqlite');
  using db = new DatabaseSync(file);
  const first = agent('first');
  const second = agent('second');
  const list = () => [first, second];
  const partial = vi.fn(async (id: string) => {
    if (id === first.id) first.running = false;
    else await new Promise<void>(() => {});
  });
  const state = aDeparture(db, list, partial);
  expect(state.decide(state.requests()[0].id, 'Stop')).toBe(true);
  state.resumeStops();
  await vi.waitFor(() => expect(partial).toHaveBeenCalledTimes(2));
  await Promise.resolve();
  state.close();
  db.close();
  first.running = true;

  using reopened = new DatabaseSync(file);
  const finish = vi.fn(async () => {
    second.running = false;
  });
  const restored = createDepartures(reopened, list, finish, () => {});
  restored.resumeStops();
  await vi.waitFor(() => expect(finish).toHaveBeenCalledExactlyOnceWith(second.id));
  expect(first.running).toBe(true);
  expect(second.running).toBe(false);
  expect(restored.requests()).toEqual([]);
  restored.close();
});

it('keeps a pending stop until the session is adopted after restart', async () => {
  using db = new DatabaseSync(':memory:');
  const row = agent('waiting');
  const state = aDeparture(
    db,
    () => [row],
    async () => {},
  );
  expect(state.decide(state.requests()[0].id, 'Stop')).toBe(true);
  state.close();

  const sessions: StartedSession[] = [];
  const stop = vi.fn(async (_session: string) => {});
  const restored = createDepartures(
    db,
    () => sessions,
    stop,
    () => {},
  );
  restored.resumeStops();
  expect(stop).not.toHaveBeenCalled();
  sessions.push(row);
  restored.resumeStops();
  await vi.waitFor(() => expect(stop).toHaveBeenCalledExactlyOnceWith(row.id));
  restored.close();
});
