import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConversationReference } from '@conduit/workspace/contracts/agent-identity';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ServerFolderHealth } from './folder-health';
import { SETTLE_MS } from './sessions-return';
import { disposeHarnesses, fakeIdentity, type HarnessOptions, harness } from './testing/fakes';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.spyOn(ServerFolderHealth.prototype, 'check');
});
afterEach(async () => {
  vi.useRealTimers();
  await disposeHarnesses();
  vi.restoreAllMocks();
});

const HOME = process.cwd();
const USER = join(HOME, 'user');
const ref: ConversationReference = {
  version: 1,
  adapterId: 'claude',
  conversationId: 'c-1',
  scope: { machineId: 'inst', storageHome: join(USER, '.claude'), cwd: HOME },
  capturedAt: { generation: 1, launchId: '0'.repeat(32) },
};
type Seed = Record<string, unknown> & { id: string };
const claude = (id: string, extra: Record<string, unknown> = {}): Seed => ({
  id,
  agentId: 'claude',
  conversationRef: ref,
  ...extra,
});

/** An engine that finds these sessions on disk; `reconcile` then tells what became of their terminals. */
function restarted(
  sessions: Seed[],
  { settings = {}, ...opts }: HarnessOptions & { settings?: Record<string, unknown> } = {},
) {
  const h = harness({
    reconciled: false,
    env: { HOME: USER },
    identityAdapters: [fakeIdentity().adapter],
    ...opts,
    files: {
      'server-settings.json': JSON.stringify({
        version: 1,
        settings: { restoreSessions: true, autoRelaunchStale: true, ...settings },
      }),
      'sessions.json': JSON.stringify({
        version: 1,
        sessions: sessions.map((s) => ({
          name: s.id,
          home: HOME,
          roots: [],
          lastGeneration: 1,
          ...s,
        })),
      }),
      ...opts.files,
    },
  });
  const lost = (...ids: string[]) => {
    for (const sessionId of ids)
      h.runtime.fire({ type: 'exit', sessionId, generation: 1, code: null, reason: 'lost' });
  };
  const started = () => h.runtime.spawns.map((s) => s.sessionId);
  const status = (id: string) => h.domain.sessions.get(id)?.status;
  return { ...h, lost, started, status };
}
async function settle() {
  // Folder checks use real filesystem I/O, which must finish before advancing their fake timeout.
  await Promise.all(vi.mocked(ServerFolderHealth.prototype.check).mock.results.map((r) => r.value));
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
}

function heldResume() {
  const { adapter } = fakeIdentity();
  const held = Promise.withResolvers<void>();
  const preparing = Promise.withResolvers<void>();
  const resume = adapter.resume.bind(adapter);
  const preparations = vi.spyOn(adapter, 'resume').mockImplementation(async (...args) => {
    preparing.resolve();
    await held.promise;
    return resume(...args);
  });
  return { adapter, preparations, preparing: preparing.promise, release: held.resolve };
}

async function preparingReturn(opts: HarnessOptions = {}) {
  const { adapter, preparations, preparing, release } = heldResume();
  const h = restarted([claude('agent')], { ...opts, identityAdapters: [adapter] });
  h.lost('agent');
  h.domain.adopted([]);
  await settle();
  await preparing;
  return { ...h, preparations, release };
}

it('refuses a prepared manual start once the session starts closing', async () => {
  const closing = Promise.withResolvers<void>();
  const heard = Promise.withResolvers<void>();
  const { adapter, preparing, release } = heldResume();
  const h = restarted([claude('agent')], {
    identityAdapters: [adapter],
    closeHeard: () => {
      closing.resolve();
      return heard.promise;
    },
  });
  h.domain.adopted([]);
  expect(h.domain.domain.sessionPolicyGeneration('agent')).toBe(1);
  const manual = h.call('sessions.start', { sessionId: 'agent' }).catch((error: unknown) => error);
  await preparing;
  expect(h.domain.domain.sessionPolicyGeneration('agent')).toBe(2);
  const removed = h.call('sessions.remove', { sessionId: 'agent' });
  await closing.promise;
  expect(h.domain.sessions.get('agent')).toBeDefined();
  expect(h.domain.domain.sessionPolicyGeneration('agent')).toBeNull();
  release();
  const result = await manual;
  heard.resolve();
  await removed;
  expect(h.started()).toEqual([]);
  expect(result).toMatchObject({ kind: 'not_found', message: 'Session no longer exists' });
});

it.each(['autoRelaunchStale', 'restoreSessions'] as const)(
  'cancels a prepared return silently when %s is switched off',
  async (key) => {
    const h = await preparingReturn();
    await h.call('serverSettings.patch', { patch: { [key]: false } });
    h.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.started()).toEqual([]);
    expect(h.status('agent')).toBe('stale');
    expect(h.logs.filter((line) => line.startsWith('warn '))).toEqual([]);
  },
);

it('cancels a prepared return as soon as the session starts closing', async () => {
  const closing = Promise.withResolvers<void>();
  const heard = Promise.withResolvers<void>();
  const h = await preparingReturn({
    closeHeard: () => {
      closing.resolve();
      return heard.promise;
    },
  });
  const removed = h.call('sessions.remove', { sessionId: 'agent' });
  await closing.promise;
  const state = JSON.parse(readFileSync(join(h.userData, 'sessions-return.json'), 'utf8'));
  h.release();
  await vi.advanceTimersByTimeAsync(0);
  const statusWhileClosing = h.status('agent');
  heard.resolve();
  await removed;
  expect(state.started).toEqual({});
  expect(statusWhileClosing).toBe('stale');
  expect(h.started()).toEqual([]);
  expect(h.logs.filter((line) => line.startsWith('warn '))).toEqual([]);
});

it.each(['foreground', 'background'] as const)(
  'retries a canceled automatic start for a %s Relaunch',
  async (mode) => {
    const h = await preparingReturn();
    await h.call('serverSettings.patch', { patch: { autoRelaunchStale: false } });
    const relaunch = h.call('sessions.relaunch', {
      sessionIds: ['agent'],
      background: mode === 'background',
    });
    const manual =
      mode === 'foreground'
        ? relaunch.then(() => h.call('sessions.start', { sessionId: 'agent' }))
        : relaunch;
    await vi.advanceTimersByTimeAsync(0);
    expect(h.preparations).toHaveBeenCalledOnce();
    h.release();
    expect(await manual).toMatchObject(
      mode === 'foreground' ? { ok: true } : { relaunched: ['agent'] },
    );
    expect(h.preparations).toHaveBeenCalledTimes(2);
    expect(h.started()).toEqual(['agent']);
  },
);

it('refuses a joined background Relaunch if close has begun when recovery cancels', async () => {
  const closing = Promise.withResolvers<void>();
  const heard = Promise.withResolvers<void>();
  const h = await preparingReturn({
    closeHeard: () => {
      closing.resolve();
      return heard.promise;
    },
  });
  await h.call('serverSettings.patch', { patch: { autoRelaunchStale: false } });
  const manual = h.call('sessions.relaunch', { sessionIds: ['agent'], background: true });
  await vi.advanceTimersByTimeAsync(0);
  const removed = h.call('sessions.remove', { sessionId: 'agent' });
  await closing.promise;
  h.release();
  const result = await manual;
  heard.resolve();
  await removed;
  expect(result).toEqual({ relaunched: [] });
  expect(h.preparations).toHaveBeenCalledOnce();
  expect(h.started()).toEqual([]);
});

it('continues the conversation of an agent, and opens an empty shell for a terminal', async () => {
  const h = restarted([claude('agent'), { id: 'terminal', agentId: 'shell:zsh' }]);
  h.lost('agent', 'terminal');
  h.domain.adopted([]);
  await settle();
  await vi.waitFor(() => expect(h.started().sort()).toEqual(['agent', 'terminal']));
  const args = (id: string) => h.runtime.spawns.find((s) => s.sessionId === id)?.spec.args;
  expect(args('agent')).toEqual(expect.arrayContaining(['--fake-resume', 'c-1']));
  expect(args('terminal')?.join(' ')).not.toContain('resume');
  expect(h.submitted).toEqual([]);
  expect(h.written).toEqual([]);
  expect([h.status('agent'), h.status('terminal')]).toEqual(['running', 'running']);
});

it('leaves stopped what would run something again, start anew, or has no folder', async () => {
  const h = restarted([
    {
      id: 'command',
      agentId: 'conduit:command',
      command: { command: 'deploy', args: ['--now'] },
    },
    { id: 'agent without a conversation', agentId: 'claude' },
    claude('agent that cannot continue', { agentId: 'sh' }),
    claude('no folder', { home: join(HOME, 'gone') }),
    claude('agent'),
  ]);
  h.lost(...h.domain.sessions.list().map((s) => s.id));
  h.domain.adopted([]);
  await settle();
  await vi.waitFor(() => expect(h.started()).toEqual(['agent']));
  await settle();
  expect(h.started()).toEqual(['agent']);
});

it('starts nothing that did not run: every session is restored, only the lost one starts', async () => {
  const h = restarted([claude('quit long ago'), claude('ran')]);
  h.lost('ran');
  h.domain.adopted([]);
  await settle();
  await vi.waitFor(() => expect(h.started()).toEqual(['ran']));
  await settle();
  expect(h.started()).toEqual(['ran']);
  expect(h.status('quit long ago')).toBe('stale');
});

it('starts the one on screen first, then the one used last', async () => {
  const h = restarted([
    claude('old', { lastActiveAt: 1 }),
    claude('on screen', { lastActiveAt: 2 }),
    claude('recent', { lastActiveAt: 3 }),
  ]);
  h.lost('old', 'on screen', 'recent');
  h.domain.adopted([]);
  h.domain.presence([{ windowId: 1, focused: true, visibleSessionIds: ['on screen'] } as never]);
  await settle();
  await vi.waitFor(() => expect(h.started()).toEqual(['on screen', 'recent', 'old']));
});

it.each([true, false])(
  'spawns once when automatic and manual relaunch overlap (automatic first: %s)',
  async (automaticFirst) => {
    const h = restarted([{ id: 'terminal', agentId: 'shell:zsh' }]);
    const spawn = h.runtime.spawn.bind(h.runtime);
    let allowSpawn = () => {};
    const pending = new Promise<void>((resolve) => {
      allowSpawn = resolve;
    });
    const attempt = vi.spyOn(h.runtime, 'spawn').mockImplementation(async (...args) => {
      await pending;
      return spawn(...args);
    });
    h.lost('terminal');
    h.domain.adopted([]);

    if (automaticFirst) {
      await settle();
      expect(attempt).toHaveBeenCalledOnce();
    }
    await h.call('sessions.relaunch', { sessionIds: ['terminal'] });
    const manual = h.call('sessions.start', { sessionId: 'terminal' });
    if (!automaticFirst) {
      await vi.waitFor(() => expect(attempt).toHaveBeenCalledOnce());
      await settle();
    }
    allowSpawn();
    expect(await manual).toHaveProperty('ok', true);
    expect(attempt).toHaveBeenCalledOnce();
    expect(h.started()).toEqual(['terminal']);
  },
);

it('a terminal lost while the engine runs never reads as exited, which would close it', async () => {
  const h = restarted([{ id: 'terminal', agentId: 'shell:zsh' }]);
  h.domain.adopted([]);
  await h.call('sessions.start', { sessionId: 'terminal' });
  h.runtime.terminals.delete('terminal');
  h.runtime.fire({
    type: 'exit',
    sessionId: 'terminal',
    generation: 2,
    code: null,
    reason: 'lost',
    cause: 'holder_lost',
  });
  expect(h.status('terminal')).toBe('stale');
  await settle();
  await vi.waitFor(() => expect(h.started()).toEqual(['terminal', 'terminal']));
});

it.each([{ autoRelaunchStale: false }, { restoreSessions: false }])(
  'starts nothing with %o',
  async (settings) => {
    const h = restarted([claude('agent')], { settings });
    h.lost('agent');
    h.domain.adopted([]);
    await settle();
    await settle();
    expect(h.started()).toEqual([]);
  },
);

it('does not relaunch a live session if restoration is turned off before its loss', async () => {
  const h = restarted([{ id: 'terminal', agentId: 'shell:zsh' }]);
  h.domain.adopted([]);
  await h.call('sessions.start', { sessionId: 'terminal' });
  await h.call('serverSettings.patch', { patch: { restoreSessions: false } });
  h.runtime.terminals.delete('terminal');
  h.runtime.fire({
    type: 'exit',
    sessionId: 'terminal',
    generation: 2,
    code: null,
    reason: 'lost',
  });
  await settle();
  expect(h.started()).toEqual(['terminal']);
});

it('starts nothing after all agents were stopped, although nobody saw them end', async () => {
  const h = restarted([claude('agent')], { files: { 'stopped-all.json': '{"version":1}' } });
  h.lost('agent');
  h.domain.adopted([]);
  await settle();
  await settle();
  expect(h.started()).toEqual([]);
  expect(existsSync(join(h.userData, 'stopped-all.json'))).toBe(false);
});

it('does not start one that was closed meanwhile', async () => {
  const h = restarted([claude('closed'), claude('agent')]);
  h.lost('closed', 'agent');
  h.domain.adopted([]);
  await h.call('sessions.remove', { sessionId: 'closed' });
  await settle();
  await vi.waitFor(() => expect(h.started()).toEqual(['agent']));
});
