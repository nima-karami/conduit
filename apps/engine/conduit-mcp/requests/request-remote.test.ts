import { describe, expect, it, vi } from 'vitest';
import type { PermissionAnswer } from '../../../../packages/workspace/conduit-mcp/policy-types';
import type {
  AnsweredBy,
  PermissionAnswerResult,
  RequestRecord,
} from '../../../../packages/workspace/conduit-mcp/request-types';
import { parseRequestsFile, serializeRequestsFile } from './request-file';
import {
  createRequestService,
  PERSIST_COALESCE_MS,
  type RemotePermissionFields,
  type RequestService,
  type RequestServiceDeps,
} from './request-service';

const T0 = Date.parse('2026-11-16T10:00:00.000Z');
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

function clock() {
  let now = T0;
  const timers = new Map<object, { fn: () => void; at: number }>();
  return {
    now: () => now,
    setTimer(fn: () => void, ms: number): unknown {
      const handle = {};
      timers.set(handle, { fn, at: now + ms });
      return handle;
    },
    clearTimer(t: unknown): void {
      if (typeof t === 'object' && t !== null) timers.delete(t);
    },
    advance(ms: number): void {
      const end = now + ms;
      for (;;) {
        let next: [object, { fn: () => void; at: number }] | undefined;
        for (const e of timers) {
          if (e[1].at <= end && (next === undefined || e[1].at < next[1].at)) next = e;
        }
        if (next === undefined) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
  };
}

function memoryIo(initial: string | null) {
  let text = initial;
  return {
    io: {
      read: () => text,
      write: async (t: string) => {
        text = t;
      },
    },
    current: () => text,
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const bob = { handle: 'bob', machineId: 'm-2' };
const EXPIRY = iso(T0 + 60 * MIN);

interface Harness {
  deps: RequestServiceDeps;
  c: ReturnType<typeof clock>;
  service: RequestService;
  store: ReturnType<typeof memoryIo>;
  onPermissionAnswer: ReturnType<
    typeof vi.fn<
      (r: RequestRecord, a: PermissionAnswer, by: AnsweredBy) => Promise<PermissionAnswerResult>
    >
  >;
}

function harness(initial: string | null = null): Harness {
  const c = clock();
  const store = memoryIo(initial);
  let seq = 0;
  const onPermissionAnswer = vi.fn(
    async (
      _r: RequestRecord,
      _a: PermissionAnswer,
      _by: AnsweredBy,
    ): Promise<PermissionAnswerResult> => ({ ok: true }),
  );
  const deps: RequestServiceDeps = {
    io: store.io,
    machineId: 'm-1',
    machineName: (id) => id,
    sessionShown: () => false,
    now: c.now,
    newId: () => `r-${++seq}`,
    setTimer: (fn, ms) => c.setTimer(fn, ms),
    clearTimer: (t) => c.clearTimer(t),
    warn: () => {},
    stampOf: (sessionId) => ({ session: sessionId, space: 'proj', lead: null }),
    budgetMs: () => 300_000,
    deliver: async () => true,
    onChanged: () => {},
    onNew: () => undefined,
    replyToQuestion: async () => true,
    scheduler: {
      resumeNow: async () => true,
      autoResumeOn: () => true,
      dismissIssue: () => undefined,
    },
    onPermissionAnswer,
  };
  const service = createRequestService(deps);
  service.start();
  return { c, service, store, onPermissionAnswer, deps };
}

const permFields = (over: Partial<RemotePermissionFields> = {}): RemotePermissionFields => ({
  tool: 'open_session' as const,
  title: 'open_session',
  why: 'open a session on bob',
  targets: [{ sessionId: null, path: '/secret/path', folder: null, projectId: null }],
  grantable: true,
  ...over,
});

describe('createRemotePermission', () => {
  it('resolves on expiry', async () => {
    const h = harness();
    const perm = h.service.createRemotePermission(bob, permFields(), iso(T0 + MIN));
    const waited = perm.ended;
    h.c.advance(MIN);
    const rec = await waited;
    expect(rec.state).toBe('expired');
    expect(rec.session).toBeNull();
    expect(rec.requester).toBe('bob@m-2');
    expect(rec.remote).toEqual({ handle: 'bob', machineId: 'm-2' });
  });
});

describe('remote records across stop and restart', () => {
  it('stop withdraws pending remote permissions and settles their waits', async () => {
    const h = harness();
    const perm = h.service.createRemotePermission(bob, permFields(), EXPIRY);
    const waited = perm.ended;
    await h.service.stop();
    const rec = await waited;
    expect(rec.state).toBe('withdrawn');
    expect(rec.withdrawReason).toBe('Conduit stopped');
  });

  it('withdraws remote permissions on restart, as local policy ones are', async () => {
    const first = harness();
    first.service.createRemotePermission(bob, permFields(), EXPIRY);
    first.c.advance(PERSIST_COALESCE_MS);
    await flush();
    const saved = first.store.current();
    expect(saved).not.toBeNull();
    const second = harness(saved);
    const [rec] = parseRequestsFile(saved, T0).file.requests;
    expect(rec.remote).toEqual({ handle: 'bob', machineId: 'm-2' });
    second.c.advance(PERSIST_COALESCE_MS);
    await flush();
    const after = parseRequestsFile(second.store.current(), T0).file.requests[0];
    expect(after.state).toBe('withdrawn');
    expect(after.withdrawReason).toBe('Conduit restarted');
  });
});

describe('remote persistence', () => {
  it('round-trips the remote requester and a remote answerer', () => {
    const rec: RequestRecord = {
      id: 'r-1',
      origin: 'm-1',
      source: 'policy',
      kind: 'permission',
      requester: 'bob@m-2',
      remote: { handle: 'bob', machineId: 'm-2' },
      session: null,
      space: null,
      lead: null,
      machine: 'm-1',
      title: 'open_session',
      body: 'why',
      options: [],
      multi: false,
      draft: null,
      thread: null,
      messageId: null,
      blocked: null,
      priority: 'normal',
      createdAt: iso(T0),
      expiresAt: EXPIRY,
      default: null,
      contentKey: '',
      state: 'answered',
      endedAt: iso(T0),
      answer: {
        outcome: 'denied',
        answeredBy: { kind: 'remote', machineId: 'm-2' },
        at: iso(T0),
      },
      withdrawnBy: null,
      withdrawReason: null,
      supersededBy: null,
      deliveredAt: null,
      permission: {
        tool: 'open_session',
        why: 'why',
        targets: [],
        lateGrant: null,
        grantable: false,
      },
    };
    const parsed = parseRequestsFile(
      serializeRequestsFile({
        version: 1,
        requests: [rec],
        presence: { state: 'here', since: iso(T0), until: null, lastAway: null },
      }),
      T0,
    );
    expect(parsed.dropped).toBe(0);
    expect(parsed.file.requests[0]).toEqual(rec);
  });

  it('reads an old record without remote as not remote', () => {
    const old = {
      id: 'r-1',
      origin: 'm-1',
      source: 'agent',
      kind: 'confirm',
      requester: 'alice',
      session: 's-alice',
      space: null,
      lead: null,
      machine: 'm-1',
      title: 't',
      body: '',
      options: [],
      multi: false,
      draft: null,
      thread: null,
      messageId: null,
      blocked: null,
      priority: 'normal',
      createdAt: iso(T0),
      expiresAt: null,
      default: null,
      contentKey: 'k',
      state: 'open',
      endedAt: null,
      answer: null,
      withdrawnBy: null,
      withdrawReason: null,
      supersededBy: null,
      deliveredAt: null,
      permission: null,
    };
    const parsed = parseRequestsFile(
      JSON.stringify({
        version: 1,
        requests: [old],
        presence: { state: 'here', since: iso(T0), until: null, lastAway: null },
      }),
      T0,
    );
    expect(parsed.file.requests[0].remote ?? null).toBeNull();
  });
});

it('lists the questions agents of other machines are waiting on', () => {
  const h = harness();
  const perm = h.service.createRemotePermission(bob, permFields(), iso(T0 + MIN));
  expect(h.service.remoteAsks()).toEqual([{ id: perm.id, handle: 'bob', machineId: 'm-2' }]);
  h.c.advance(10 * MIN);
  expect(h.service.remoteAsks()).toEqual([]);
});
