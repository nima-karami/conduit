import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionView } from '../../../packages/workspace/contracts/server-protocol';
import type { ReportedStatus } from '../../../packages/workspace/contracts/terminal-runtime';
import type { TimedMessage } from '../../../packages/workspace/messages/timed-messages';
import type { HookPost } from '../contracts/hook-protocol';
import { FEED_GAP_SETTLE_MS } from '../domain/claude-feed-gap';
import { disposeHarnesses, harness, isFault, type RecordedEvent } from '../domain/testing/fakes';
import { claudeSettingsFileOf } from './claude-hook-settings';

afterEach(disposeHarnesses);

const ESC = '\x1b';
const viewOf = (h: ReturnType<typeof harness>, id: string): SessionView | undefined =>
  h.domain.snapshot().sessions.find((s) => s.id === id);

async function live(h: ReturnType<typeof harness>, extra: Record<string, unknown> = {}) {
  const id = await h.create(extra);
  await h.call('sessions.start', { sessionId: id });
  return id;
}

const data = (h: ReturnType<typeof harness>, sessionId: string, chunk: string) => {
  h.runtime.fire({ type: 'data', sessionId, generation: 1, data: chunk });
};

describe('server domain: event order', () => {
  afterEach(() => vi.useRealTimers());

  it('emits sessions.opened before the sessions.changed that first lists the session', async () => {
    const h = harness();
    const id = await h.create({ placement: { nearSessionId: 'x', focus: false } });
    await vi.waitFor(() => expect(h.types()).toContain('sessions.changed'));
    const opened = h.events.findIndex((e) => e.type === 'sessions.opened');
    const changed = h.events.findIndex(
      (e) =>
        e.type === 'sessions.changed' &&
        (e.data as { sessions: SessionView[] }).sessions.some((s) => s.id === id),
    );
    expect(opened).toBeGreaterThanOrEqual(0);
    expect(opened).toBeLessThan(changed);
    expect(h.events[opened]?.data).toEqual({ sessionId: id, openerSessionId: 'x', focus: false });
  });

  it('emits timers.fired before the timers.changed of that fire', async () => {
    const h = harness({ e2e: true });
    const id = await live(h);
    await h.call('timers.set', {
      schedule: { sessionId: id, message: 'go', trigger: { kind: 'in', delayMs: 1 } },
    });
    // The PTY settle window holds a fresh launch's delivery; the e2e clock seam moves past it.
    await h.call('timers.test', { op: 'advance', ms: 10_000 });
    // The first timers.changed that carries the fire (its lastFire) must come after timers.fired.
    const showsFire = (e: RecordedEvent) =>
      e.type === 'timers.changed' &&
      (e.data as { schedules: TimedMessage[] }).schedules.some((s) => s.lastFire !== undefined);
    await vi.waitFor(() => expect(h.events.some(showsFire)).toBe(true));
    const fired = h.types().indexOf('timers.fired');
    expect(fired).toBeGreaterThanOrEqual(0);
    expect(fired).toBeLessThan(h.events.findIndex(showsFire));
    expect(h.submitted).toEqual([{ sessionId: id, text: 'go', bracketed: false, settle: 'quiet' }]);
  });

  it('refuses timers.test unless started for e2e', async () => {
    const h = harness();
    await expect(h.call('timers.test', { op: 'advance', ms: 1 })).rejects.toSatisfy((e: unknown) =>
      isFault(e, 'refused'),
    );
  });

  it('re-evaluates due timers on system.resumed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const h = harness();
    const id = await live(h);
    await h.call('timers.set', {
      schedule: { sessionId: id, message: 'wake', trigger: { kind: 'in', delayMs: 60_000 } },
    });
    // The machine slept past the due time: the clock moved, the armed timeout never ran.
    vi.setSystemTime(Date.now() + 3_600_000);
    await h.call('system.resumed');
    // Microtasks only: advancing the fake clock would run the armed timeout and prove nothing.
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(h.submitted).toEqual([
      { sessionId: id, text: 'wake', bracketed: false, settle: 'quiet' },
    ]);
  });
});

/** Two hours ahead: with a fixed time, the tests failed in that one minute of each day. */
function limitNotice() {
  const at = new Date(Date.now() + 2 * 60 * 60 * 1000)
    .toLocaleTimeString('en-US', {
      timeZone: 'America/Toronto',
      hour: 'numeric',
      minute: '2-digit',
    })
    .replace(/\s/g, '')
    .toLowerCase();
  return `You've hit your session limit · resets ${at} (America/Toronto)`;
}

describe('server domain: internal subscribers on C1 data', () => {
  // see spec 2026-11-13-scheduler-auto-resume R6: rules read the rendered screen, not the tail.
  it('arms one resume job from a limit notice on the rendered screen, per autoResume', async () => {
    const h = harness();
    const notice = [limitNotice(), 'line under it', 'another', 'and a third'];
    const id = await live(h, { agentId: 'claude' });
    h.runtime.screens.set(id, notice);
    data(h, id, 'x');
    const resumeJobs = (sid: string) =>
      (h.domain.snapshot().timers.jobs ?? []).filter(
        (j) => j.sessionId === sid && j.trigger.kind === 'limit-reset',
      );
    await vi.waitFor(() => expect(resumeJobs(id)).toHaveLength(1), { timeout: 3000 });

    await h.call('serverSettings.patch', { patch: { autoResume: 'off' } });
    const other = await live(h, { agentId: 'claude' });
    h.runtime.screens.set(other, notice);
    data(h, other, 'x');
    await vi.waitFor(
      () =>
        expect(h.domain.snapshot().timers.episodes?.some((e) => e.sessionId === other)).toBe(true),
      { timeout: 3000 },
    );
    expect(resumeJobs(other)).toHaveLength(0);
    expect(h.resumeIssues.get(other)).toMatch(/auto-resume is off/);
  });

  it('a Claude StopFailure hook with a status-line reset arms one job; human input resolves the episode', async () => {
    const h = harness();
    const id = await live(h, { agentId: 'claude' });
    const resetSec = Math.floor(Date.now() / 1000) + 3600;
    h.domain.hookPost(id, {
      conduitHook: 1,
      token: 't',
      event: 'StatusLine',
      payload: { rate_limits: { five_hour: { used_percentage: 100, resets_at: resetSec } } },
    });
    h.domain.hookPost(id, {
      conduitHook: 1,
      token: 't',
      event: 'StopFailure',
      payload: { hook_event_name: 'StopFailure', error: 'rate_limit' },
    });
    const jobs = (h.domain.snapshot().timers.jobs ?? []).filter((j) => j.sessionId === id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.nextAt).toBe(resetSec * 1000 + 120_000);
    h.domain.humanInput(id);
    expect(h.domain.snapshot().timers.episodes?.find((e) => e.sessionId === id)?.state).toBe(
      'resumed',
    );
  });

  it('scheduler.setSessionAutoResume off cancels an armed resume; history lists it; on re-arms', async () => {
    const h = harness();
    const id = await live(h, { agentId: 'claude' });
    const resetSec = Math.floor(Date.now() / 1000) + 3600;
    h.domain.hookPost(id, {
      conduitHook: 1,
      token: 't',
      event: 'StatusLine',
      payload: { rate_limits: { five_hour: { used_percentage: 100, resets_at: resetSec } } },
    });
    h.domain.hookPost(id, {
      conduitHook: 1,
      token: 't',
      event: 'StopFailure',
      payload: { error: 'rate_limit' },
    });
    await h.call('scheduler.setSessionAutoResume', { sessionId: id, mode: 'off' });
    const history = (await h.call('scheduler.history', { sessionId: id })) as {
      jobs: { state: string }[];
      episodes: { state: string }[];
    };
    expect(history.jobs.map((j) => j.state)).toEqual(['cancelled']);
    expect(history.episodes.map((e) => e.state)).toEqual(['open']);
    await h.call('scheduler.setSessionAutoResume', { sessionId: id, mode: 'inherit' });
    const live2 = (h.domain.snapshot().timers.jobs ?? []).filter(
      (j) => j.sessionId === id && j.state === 'armed',
    );
    expect(live2).toHaveLength(1);
    await expect(
      h.call('scheduler.setSessionAutoResume', { sessionId: id, mode: 'sometimes' }),
    ).rejects.toSatisfy((e: unknown) => isFault(e, 'refused'));
  });

  it('domain.limit.autoResumeOn sets the session mode and re-reads it', async () => {
    const h = harness();
    const id = await live(h, { agentId: 'claude' });
    const resetSec = Math.floor(Date.now() / 1000) + 3600;
    h.domain.hookPost(id, {
      conduitHook: 1,
      token: 't',
      event: 'StatusLine',
      payload: { rate_limits: { five_hour: { used_percentage: 100, resets_at: resetSec } } },
    });
    h.domain.hookPost(id, {
      conduitHook: 1,
      token: 't',
      event: 'StopFailure',
      payload: { error: 'rate_limit' },
    });
    await h.call('scheduler.setSessionAutoResume', { sessionId: id, mode: 'off' });
    const armed = () =>
      (h.domain.snapshot().timers.jobs ?? []).filter(
        (j) => j.sessionId === id && j.state === 'armed',
      );
    expect(armed()).toHaveLength(0);
    expect(h.domain.domain.limit.autoResumeOn(id)).toBe(true);
    expect(armed()).toHaveLength(1);
    expect(h.domain.domain.limit.autoResumeOn('no-such-session')).toBe(false);
  });

  it('turning auto-resume off globally cancels an armed resume', async () => {
    const h = harness();
    const id = await live(h, { agentId: 'claude' });
    h.domain.hookPost(id, {
      conduitHook: 1,
      token: 't',
      event: 'StatusLine',
      payload: {
        rate_limits: {
          five_hour: { used_percentage: 100, resets_at: Math.floor(Date.now() / 1000) + 3600 },
        },
      },
    });
    h.domain.hookPost(id, {
      conduitHook: 1,
      token: 't',
      event: 'StopFailure',
      payload: { error: 'rate_limit' },
    });
    await h.call('serverSettings.patch', { patch: { autoResume: 'off' } });
    expect(
      (h.domain.snapshot().timers.jobs ?? []).filter((j) => j.sessionId === id)[0]?.state,
    ).toBe('cancelled');
  });

  it('reads bracketed paste from the attach paint, where a CLI that set it at startup shows it', async () => {
    const h = harness();
    const id = await live(h);
    h.runtime.fire({
      type: 'paint',
      sessionId: id,
      generation: 1,
      data: `${ESC}[?2004hprompt> `,
      size: { cols: 80, rows: 24 },
      cause: 'attach',
    });
    expect(h.domain.domain.bracketedPaste(id)).toBe(true);
    h.runtime.fire({
      type: 'paint',
      sessionId: id,
      generation: 1,
      data: 'repaint without modes',
      size: { cols: 80, rows: 24 },
      cause: 'gap',
    });
    // Every paint is the full screen, modes included: one without ?2004h means off.
    expect(h.domain.domain.bracketedPaste(id)).toBe(false);
  });

  it('a Claude launch with injected hooks is structured from the start (R13)', async () => {
    const notice = [limitNotice(), 'a', 'b', 'c'];
    // Without hooks: rules open the episode, and a sustained busy edge resumes it.
    const plain = harness();
    const p = await live(plain, { agentId: 'claude' });
    plain.runtime.screens.set(p, notice);
    data(plain, p, 'x');
    const ep = (h: typeof plain, id: string) =>
      h.domain.snapshot().timers.episodes?.find((e) => e.sessionId === id);
    await vi.waitFor(() => expect(ep(plain, p)?.state).toBe('open'), { timeout: 3000 });
    plain.state.busy = true;
    plain.attentionChanged();
    await vi.waitFor(() => expect(ep(plain, p)?.state).toBe('resumed'), { timeout: 4000 });

    // With hooks: the same notice opens nothing (the hooks speak), and a hook-opened episode
    // survives a sustained busy edge.
    const hooked = harness({
      launchArgs: (sid, userData) => [
        '--settings',
        claudeSettingsFileOf(join(userData, 'conduit-mcp'), sid),
      ],
    });
    const id = await live(hooked, { agentId: 'claude' });
    hooked.runtime.screens.set(id, notice);
    data(hooked, id, 'x');
    await new Promise((r) => setTimeout(r, 1_500));
    expect(ep(hooked, id)).toBeUndefined();
    hooked.domain.hookPost(id, {
      conduitHook: 1,
      token: 't',
      event: 'StopFailure',
      payload: { error: 'rate_limit' },
    });
    expect(ep(hooked, id)?.state).toBe('open');
    hooked.state.busy = true;
    hooked.attentionChanged();
    await new Promise((r) => setTimeout(r, 2_300));
    expect(ep(hooked, id)?.state).toBe('open');

    // A user's own --settings is not Conduit's hooks: rules still speak for that session.
    const own = harness({ launchArgs: () => ['--settings', '/home/u/my-settings.json'] });
    const o = await live(own, { agentId: 'claude' });
    own.runtime.screens.set(o, notice);
    data(own, o, 'x');
    await vi.waitFor(() => expect(ep(own, o)?.state).toBe('open'), { timeout: 3000 });
  }, 25_000);

  it('tracks bracketed paste for every session, not only scoped ones (spec R2)', async () => {
    const h = harness();
    const id = await live(h);
    data(h, id, `${ESC}[?2004h`);
    expect(h.domain.domain.bracketedPaste(id)).toBe(true);
    data(h, id, `${ESC}[?2004l`);
    expect(h.domain.domain.bracketedPaste(id)).toBe(false);
  });

  it('moves a session out of its space through C2', async () => {
    const h = harness();
    await h.call('projects.create', { name: 'Work', requestId: 1 });
    const projectId = h.domain.snapshot().stores.projects.find((p) => p.name === 'Work')?.id;
    expect(projectId).toEqual(expect.any(String));
    const id = await live(h);
    await h.call('sessions.mutate', {
      sessionId: id,
      mutation: { op: 'setProject', projectId, confirmedGains: [] },
    });
    expect(viewOf(h, id)?.projectId).toBe(projectId);
    expect(
      await h.call('sessions.mutate', {
        sessionId: id,
        mutation: { op: 'setProject', projectId: null, confirmedGains: [] },
      }),
    ).toEqual({ ok: true });
    expect(viewOf(h, id)?.projectId).toBeUndefined();
  });

  it('tracks bracketed paste for runAddDir and notes the paste as a draft before writing', async () => {
    const h = harness();
    const extra = join(h.userData, 'extra');
    mkdirSync(extra);
    const id = await live(h, { agentId: 'claude' });
    expect(
      await h.call('sessions.mutate', { sessionId: id, mutation: { op: 'addRoot', path: extra } }),
    ).toEqual({ ok: true });
    await vi.waitFor(() => expect(viewOf(h, id)?.agentScope?.typeable).toEqual([extra]));
    expect(await h.call('sessions.addDirs', { sessionId: id, requestId: 1 })).toEqual({
      sessionId: id,
      ok: false,
      reason: 'notReady',
    });
    data(h, id, `${ESC}[?2004h`);
    expect(await h.call('sessions.addDirs', { sessionId: id, requestId: 2 })).toEqual({
      sessionId: id,
      ok: true,
    });
    const paste = `${ESC}[200~/add-dir ${extra}${ESC}[201~`;
    expect(h.drafts).toEqual([{ sessionId: id, data: paste }]);
    expect(h.written).toEqual([{ sessionId: id, data: paste, generation: 1 }]);
    // scopes.output: claude confirming the folder ends the drift.
    data(h, id, `\u23BF  Added ${extra} as a working directory for this session\r\n`);
    await vi.waitFor(() => expect(viewOf(h, id)?.agentScope).toBeUndefined());
  });

  it('an unseen folder that goes missing drops out of the agent scope', async () => {
    const h = harness();
    const extra = join(h.userData, 'extra');
    mkdirSync(extra);
    const id = await live(h, { agentId: 'claude' });
    await h.call('sessions.mutate', { sessionId: id, mutation: { op: 'addRoot', path: extra } });
    await vi.waitFor(() => expect(viewOf(h, id)?.agentScope?.typeable).toEqual([extra]));
    rmSync(extra, { recursive: true });
    // The addRoot's own health check may still be in flight and answer the first suspect.
    await vi.waitFor(async () => {
      await h.call('folders.suspect', { sessionId: id, path: extra });
      expect(viewOf(h, id)?.missingRoots).toEqual([extra]);
    });
    await vi.waitFor(() => expect(viewOf(h, id)?.agentScope).toBeUndefined());
  });

  it('refuses add-dir while attention says busy', async () => {
    const h = harness();
    const extra = join(h.userData, 'extra');
    mkdirSync(extra);
    const id = await live(h, { agentId: 'claude' });
    await h.call('sessions.mutate', { sessionId: id, mutation: { op: 'addRoot', path: extra } });
    await vi.waitFor(() => expect(viewOf(h, id)?.agentScope?.typeable).toEqual([extra]));
    data(h, id, `${ESC}[?2004h`);
    h.state.busy = true;
    expect(await h.call('sessions.addDirs', { sessionId: id, requestId: 1 })).toMatchObject({
      ok: false,
      reason: 'busy',
    });
    expect(h.written).toEqual([]);
  });

  it('follows the cwd from OSC reports into SessionView.cwd, never the app repo fields', async () => {
    const h = harness();
    const sub = join(h.home, 'sub');
    mkdirSync(sub);
    const id = await live(h);
    data(h, id, `${ESC}]7;${pathToFileURL(sub).href}\x07`);
    const slash = (p: string | undefined) => p?.replace(/\\/g, '/').toLowerCase();
    await vi.waitFor(() => expect(slash(viewOf(h, id)?.cwd)).toBe(slash(sub)));
    const view = viewOf(h, id) ?? {};
    for (const k of ['repos', 'repoGit', 'activeRepoRoot', 'autoRepoRoot', 'pinnedRepoRoot'])
      expect(k in view).toBe(false);
  });

  it('applies hc titles and runtime facts to the view', async () => {
    const h = harness();
    const id = await live(h);
    h.runtime.fire({ type: 'title', sessionId: id, title: 'my build' });
    h.runtime.fire({ type: 'status', sessionId: id, status: { state: 'working' } });
    h.runtime.fire({ type: 'size', sessionId: id, size: { cols: 100, rows: 40 } });
    const view = viewOf(h, id);
    expect(view?.name).toBe('my build');
    expect(view?.runtime).toEqual({
      generation: 1,
      spawn: 'live',
      reportedStatus: { state: 'working' },
      lastSize: { cols: 100, rows: 40 },
    });
    h.runtime.fire({ type: 'exit', sessionId: id, generation: 1, code: 0, reason: 'exited' });
    expect(viewOf(h, id)).toMatchObject({ status: 'exited', runtime: { spawn: 'none' } });
  });

  it('announces another state, and not how far a program got', async () => {
    const h = harness();
    const id = await live(h);
    const report = (status: ReportedStatus) =>
      h.runtime.fire({ type: 'status', sessionId: id, status });
    const lists = () => h.types().filter((type) => type === 'sessions.changed').length;
    report({ state: 'working', progress: 1 });
    // Whatever the start still had to say is out by then.
    await wait(400);
    const before = lists();
    for (let progress = 2; progress < 10; progress++) report({ state: 'working', progress });
    await wait(400);
    expect(lists()).toBe(before);
    report({ state: 'done' });
    await vi.waitFor(() => expect(lists()).toBeGreaterThan(before));
  });

  it('marks spawn unconfirmed on a C1 unconfirmed event and live on a late registration', async () => {
    const h = harness();
    const id = await h.create();
    h.runtime.fire({ type: 'unconfirmed', sessionId: id, generation: 4, launchId: 'a'.repeat(32) });
    expect(viewOf(h, id)?.runtime).toMatchObject({ spawn: 'unconfirmed', generation: 4 });
    h.runtime.fire({ type: 'spawned', sessionId: id, generation: 4, size: { cols: 80, rows: 24 } });
    expect(viewOf(h, id)?.runtime).toMatchObject({ spawn: 'live', generation: 4 });
  });
});

describe('server domain: attention facts', () => {
  it('every sessions.changed view carries the neutral facts the services layer overrides', async () => {
    const h = harness();
    const id = await h.create();
    await vi.waitFor(() => expect(h.types()).toContain('sessions.changed'));
    const views = h.events
      .filter((e) => e.type === 'sessions.changed')
      .flatMap((e) => (e.data as { sessions: SessionView[] }).sessions)
      .filter((s) => s.id === id);
    expect(views.length).toBeGreaterThan(0);
    for (const v of views) expect(v).toMatchObject({ attentionReason: null, completions: 0 });
  });
});

describe('server domain: observed lane wiring', () => {
  const post = (event: HookPost['event'], payload: unknown): HookPost => ({
    conduitHook: 1,
    token: 't',
    event,
    payload,
  });
  const use = (uuid: string, toolUseId: string): string =>
    JSON.stringify({
      type: 'assistant',
      uuid,
      isSidechain: false,
      message: { content: [{ type: 'tool_use', id: toolUseId, name: 'Bash' }] },
    });

  it('a Claude PostToolUse reaches the observed lane as its command', async () => {
    const h = harness();
    const id = await live(h, { agentId: 'claude' });
    h.domain.hookPost(
      id,
      post('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' }, cwd: '/w' }),
    );
    expect(h.observed).toEqual([
      {
        sessionId: id,
        cli: 'claude',
        entry: { action: { kind: 'command', command: 'npm test', cwd: '/w' }, failed: false },
      },
    ]);
  });

  it('a PostToolUse for a session the domain does not know writes no row', () => {
    const h = harness();
    h.domain.hookPost(
      'no-such-session',
      post('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 't1' }),
    );
    expect(h.observed).toEqual([]);
  });

  it('a PostToolUseFailure keeps its action and marks it failed', async () => {
    const h = harness();
    const id = await live(h, { agentId: 'claude' });
    h.domain.hookPost(
      id,
      post('PostToolUseFailure', {
        tool_name: 'Edit',
        tool_input: { file_path: 'src/a.ts' },
      }),
    );
    expect(h.observed).toEqual([
      {
        sessionId: id,
        cli: 'claude',
        entry: { action: { kind: 'file-change', paths: ['src/a.ts'] }, failed: true },
      },
    ]);
  });

  it('a Codex action reaches the observed lane as cli codex', () => {
    const h = harness();
    const action = {
      kind: 'command' as const,
      command: 'npm test',
      cwd: '/w',
      exitCode: 0,
      durationMs: 12,
    };
    h.codexWatch.deps().onAction('s-codex', action);
    expect(h.observed).toEqual([{ sessionId: 's-codex', cli: 'codex', entry: { action } }]);
  });

  it('a Codex feed that went dark reaches the observed lane as a feed entry', () => {
    const h = harness();
    h.codexWatch.deps().onFeed('s-codex', 'unavailable');
    expect(h.observed).toEqual([
      { sessionId: 's-codex', cli: 'codex', entry: { feed: 'unavailable' } },
    ]);
  });

  it('a codex launch tracks the session; deleting it untracks it', async () => {
    const h = harness({
      files: {
        'agents.json': JSON.stringify([
          {
            id: 'codex',
            label: 'Codex',
            command: 'codex',
            args: [],
            icon: 'terminal',
            color: 'green',
            cwdStrategy: 'workspaceFolder',
          },
        ]),
      },
    });
    const id = await live(h, { agentId: 'codex' });
    expect(h.codexWatch.calls).toContain(`track:${id}`);
    const beforeDelete = h.codexWatch.calls.length;
    await h.call('sessions.remove', { sessionId: id });
    expect(h.codexWatch.calls.slice(beforeDelete)).toEqual([`untrack:${id}`]);
  });

  /** Transcripts live where Claude writes them, so the confinement in the Stop path accepts them. */
  const projectDir = (dir: string): string => {
    const p = join(dir, '.claude', 'projects', 'p');
    mkdirSync(p, { recursive: true });
    return p;
  };
  const gapOpts = (dir: string) => ({
    env: { CLAUDE_CONFIG_DIR: join(dir, '.claude') },
    transcriptSize: async (p: string) => statSync(p).size,
  });

  describe('Claude feed gap through the domain', () => {
    const gapRows = (h: ReturnType<typeof harness>) =>
      h.observed.filter((o) => typeof o.entry === 'object' && o.entry !== null && 'gap' in o.entry);

    /** Runs `body` with the gap check's settle timer on fake timers; the file I/O is real. */
    const withSettle = async (body: () => Promise<void>): Promise<void> => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        await body();
      } finally {
        vi.useRealTimers();
      }
    };

    it('a tool call whose post never arrives is recorded as a gap after the Stop settles', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'obs-gap-'));
      const transcript = join(projectDir(dir), 'session.jsonl');
      try {
        const h = harness(gapOpts(dir));
        const id = await live(h, { agentId: 'claude' });
        writeFileSync(transcript, `${use('u0', 'toolu_0')}\n`);
        await withSettle(async () => {
          h.domain.hookPost(id, post('Stop', { transcript_path: transcript }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          appendFileSync(transcript, `${use('u1', 'toolu_1')}\n`);
          h.domain.hookPost(id, post('Stop', { transcript_path: transcript }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          await vi.waitFor(() =>
            expect(gapRows(h)).toEqual([{ sessionId: id, cli: 'claude', entry: { gap: 1 } }]),
          );
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('a PostToolUse with agent_id does not count toward the main session gap', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'obs-gap-'));
      const transcript = join(projectDir(dir), 'session.jsonl');
      try {
        const h = harness(gapOpts(dir));
        const id = await live(h, { agentId: 'claude' });
        writeFileSync(transcript, `${use('u0', 'toolu_0')}\n`);
        await withSettle(async () => {
          h.domain.hookPost(id, post('Stop', { transcript_path: transcript }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          appendFileSync(transcript, `${use('u1', 'toolu_1')}\n`);
          h.domain.hookPost(
            id,
            post('PostToolUse', {
              tool_name: 'Bash',
              tool_input: { command: 'ls' },
              tool_use_id: 'toolu_1',
              agent_id: 'sub-1',
            }),
          );
          h.domain.hookPost(id, post('Stop', { transcript_path: transcript }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          await vi.waitFor(() =>
            expect(gapRows(h)).toEqual([{ sessionId: id, cli: 'claude', entry: { gap: 1 } }]),
          );
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('a matching main-session post clears the call, so the next Stop reports only its own loss', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'obs-gap-'));
      const transcript = join(projectDir(dir), 'session.jsonl');
      try {
        const h = harness(gapOpts(dir));
        const id = await live(h, { agentId: 'claude' });
        writeFileSync(transcript, `${use('u0', 'toolu_0')}\n`);
        await withSettle(async () => {
          h.domain.hookPost(id, post('Stop', { transcript_path: transcript }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          appendFileSync(transcript, `${use('u1', 'toolu_1')}\n`);
          h.domain.hookPost(
            id,
            post('PostToolUse', {
              tool_name: 'Bash',
              tool_input: { command: 'ls' },
              tool_use_id: 'toolu_1',
            }),
          );
          h.domain.hookPost(id, post('Stop', { transcript_path: transcript }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          appendFileSync(transcript, `${use('u2', 'toolu_2')}\n`);
          h.domain.hookPost(id, post('Stop', { transcript_path: transcript }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          await vi.waitFor(() =>
            expect(gapRows(h)).toEqual([{ sessionId: id, cli: 'claude', entry: { gap: 1 } }]),
          );
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('deleting a session drops its pending check; another session still reports its gap', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'obs-gap-'));
      const a = join(projectDir(dir), 'a.jsonl');
      const b = join(projectDir(dir), 'b.jsonl');
      try {
        const h = harness(gapOpts(dir));
        const idA = await live(h, { agentId: 'claude' });
        const idB = await live(h, { agentId: 'claude' });
        writeFileSync(a, `${use('u0', 'toolu_0')}\n`);
        writeFileSync(b, `${use('u0', 'toolu_0')}\n`);
        await withSettle(async () => {
          h.domain.hookPost(idA, post('Stop', { transcript_path: a }));
          h.domain.hookPost(idB, post('Stop', { transcript_path: b }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          appendFileSync(a, `${use('u1', 'toolu_1')}\n`);
          appendFileSync(b, `${use('u1', 'toolu_1')}\n`);
          h.domain.hookPost(idA, post('Stop', { transcript_path: a }));
          await h.call('sessions.remove', { sessionId: idA });
          h.domain.hookPost(idB, post('Stop', { transcript_path: b }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          await vi.waitFor(() =>
            expect(gapRows(h)).toEqual([{ sessionId: idB, cli: 'claude', entry: { gap: 1 } }]),
          );
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('a transcript_path outside the Claude projects dir is never read, while an inside one still checks', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'obs-gap-'));
      const outside = join(dir, 'outside.jsonl');
      const inside = join(projectDir(dir), 'inside.jsonl');
      try {
        const h = harness(gapOpts(dir));
        const idOut = await live(h, { agentId: 'claude' });
        const idIn = await live(h, { agentId: 'claude' });
        writeFileSync(outside, `${use('u0', 'toolu_0')}\n`);
        writeFileSync(inside, `${use('u0', 'toolu_0')}\n`);
        await withSettle(async () => {
          h.domain.hookPost(idOut, post('Stop', { transcript_path: outside }));
          h.domain.hookPost(idIn, post('Stop', { transcript_path: inside }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          appendFileSync(outside, `${use('u1', 'toolu_1')}\n`);
          appendFileSync(inside, `${use('u1', 'toolu_1')}\n`);
          h.domain.hookPost(idOut, post('Stop', { transcript_path: outside }));
          h.domain.hookPost(idIn, post('Stop', { transcript_path: inside }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          await vi.waitFor(() =>
            expect(gapRows(h)).toEqual([{ sessionId: idIn, cli: 'claude', entry: { gap: 1 } }]),
          );
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('a Stop and a PostToolUse that arrive after the session is deleted write no row', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'obs-gap-'));
      const gone = join(projectDir(dir), 'gone.jsonl');
      const other = join(projectDir(dir), 'other.jsonl');
      try {
        const h = harness(gapOpts(dir));
        const idGone = await live(h, { agentId: 'claude' });
        const idOther = await live(h, { agentId: 'claude' });
        writeFileSync(gone, `${use('u0', 'toolu_0')}\n`);
        writeFileSync(other, `${use('u0', 'toolu_0')}\n`);
        await h.call('sessions.remove', { sessionId: idGone });
        await withSettle(async () => {
          // The feed-gap check is one queue: the other session's row lands only after the deleted
          // session's checks have run, so its row is the signal that they have drained.
          h.domain.hookPost(idGone, post('Stop', { transcript_path: gone }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          appendFileSync(gone, `${use('u1', 'toolu_1')}\n`);
          h.domain.hookPost(idGone, post('Stop', { transcript_path: gone }));
          h.domain.hookPost(
            idGone,
            post('PostToolUse', {
              tool_name: 'Bash',
              tool_input: { command: 'ls' },
              tool_use_id: 'toolu_2',
            }),
          );
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          h.domain.hookPost(idOther, post('Stop', { transcript_path: other }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          appendFileSync(other, `${use('u1', 'toolu_1')}\n`);
          h.domain.hookPost(idOther, post('Stop', { transcript_path: other }));
          vi.advanceTimersByTime(FEED_GAP_SETTLE_MS);
          await vi.waitFor(() =>
            expect(gapRows(h)).toEqual([{ sessionId: idOther, cli: 'claude', entry: { gap: 1 } }]),
          );
        });
        expect(h.observed.filter((o) => o.sessionId === idGone)).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
