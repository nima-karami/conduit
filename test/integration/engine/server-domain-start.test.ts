import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDomain } from '../../../apps/engine/domain';
import {
  disposeHarnesses,
  FakeRuntime,
  fakeIdentity,
  harness,
  isFault,
} from '../../../apps/engine/domain/testing/fakes';
import { createPersistentTokenStore } from '../../../apps/engine/mcp/token-file';
import { hcLabelsFor, runtimeHarness } from '../../../apps/engine/runtime/testing/harness';
import type { SessionStartResult } from '../../../packages/workspace/contracts/server-protocol';
import { PTY_SETTLE_MS } from '../../../packages/workspace/messages/timed-messages';
import { COMMAND_AGENT_ID } from '../../../packages/workspace/sessions/session-command';

type Started = Extract<SessionStartResult, { ok: true; target: unknown }>;

const start = async (h: ReturnType<typeof harness>, sessionId: string) =>
  (await h.call('sessions.start', { sessionId })) as SessionStartResult;

const persisted = (userData: string) =>
  JSON.parse(readFileSync(join(userData, 'sessions.json'), 'utf8')) as {
    sessions: { id: string; lastGeneration?: number }[];
  };

afterEach(disposeHarnesses);

describe('server domain: sessions.start', () => {
  it('allocates the generation from the persisted lastGeneration, so it survives a restart', async () => {
    const a = harness();
    const id = await a.create();
    const first = (await start(a, id)) as Started;
    expect(first.generation).toBe(1);
    expect(a.runtime.spawns[0]?.ids.generation).toBe(1);
    expect(a.runtime.spawns[0]?.ids.launchId).toMatch(/^[0-9a-f]{32}$/);
    expect(persisted(a.userData).sessions.find((s) => s.id === id)?.lastGeneration).toBe(1);

    await a.domain.dispose();
    const b = harness({ userData: a.userData });
    b.domain.adopted([]);
    const second = (await start(b, id)) as Started;
    expect(second.generation).toBe(2);
    expect(b.runtime.spawns[0]?.labels['conduit.generation']).toBe('2');
  });

  it('tracks spawned Codex launch IDs and retires the old association on relaunch', async () => {
    const h = harness({ identityAdapters: [fakeIdentity('codex').adapter] });
    await h.domain.dispose();
    const tracks: { sessionId: string; ids: { generation: number; launchId: string } }[] = [];
    const retirements: string[] = [];
    let active: { generation: number; launchId: string } | null = null;
    const claude = h.deps.detectClis()[0];
    if (!claude) throw new Error('missing test CLI');
    h.deps.detectClis = () => [{ ...claude, id: 'codex', command: 'codex' }];
    h.deps.createCodexWatch = () => ({
      track: (sessionId, value) => {
        active = value.ids;
        tracks.push({ sessionId, ids: value.ids });
      },
      untrack: (sessionId) => {
        active = null;
        retirements.push(sessionId);
      },
      linkPosture: (_sessionId, ids) =>
        active?.generation === ids.generation && active.launchId === ids.launchId,
      getPosture: () => null,
      unlinkPosture: (_sessionId, ids) => {
        if (active?.generation === ids.generation && active.launchId === ids.launchId)
          active = null;
      },
      boundFile: () => null,
      dispose: () => {},
    });
    const domain = createDomain(h.deps);
    domain.adopted([]);
    const call = async (method: string, params: Record<string, unknown>) => {
      const answer = await domain.handle({ id: 1, method, params });
      if (!answer || 'error' in answer || !('result' in answer))
        throw new Error(`failed ${method}`);
      return answer.result;
    };
    try {
      const created = (await call('sessions.create', { agentId: 'codex', home: h.home })) as {
        sessionId: string;
      };
      const id = created.sessionId;
      await call('sessions.start', { sessionId: id });
      const first = h.runtime.spawns[0]?.ids;
      if (!first) throw new Error('first spawn missing');
      expect(tracks[0]).toEqual({ sessionId: id, ids: first });
      expect(domain.domain.codexPosture.link(id, first, 'thread')).toBe(true);
      await call('sessions.restart', { sessionId: id });
      expect(domain.domain.codexPosture.link(id, first, 'thread')).toBe(false);
      await call('sessions.relaunch', { sessionIds: [id] });
      await call('sessions.start', { sessionId: id });
      const second = h.runtime.spawns[1]?.ids;
      if (!second) throw new Error('second spawn missing');
      expect(second.generation).toBe(first.generation + 1);
      expect(second.launchId).not.toBe(first.launchId);
      expect(tracks[1]).toEqual({ sessionId: id, ids: second });
      expect(retirements).toEqual([id, id]);
      expect(domain.domain.codexPosture.link(id, first, 'thread')).toBe(false);
      expect(domain.domain.codexPosture.link(id, second, 'thread')).toBe(true);
    } finally {
      await domain.dispose();
    }
  });

  it('does not reserve or spawn a launch when sessions.json cannot be updated', async () => {
    const newer = JSON.stringify({ version: 99, sessions: [] });
    const h = harness({ files: { 'sessions.json': newer } });
    const id = await h.create();

    await expect(start(h, id)).rejects.toSatisfy((e: unknown) => isFault(e, 'unavailable'));
    expect(h.runtime.spawns).toHaveLength(0);
    expect(h.domain.sessions.get(id)).not.toHaveProperty('lastGeneration');
    expect(readFileSync(join(h.userData, 'sessions.json'), 'utf8')).toBe(newer);
  });

  it('rolls back the generation and does not spawn when launch persistence fails', async () => {
    const h = harness();
    const id = await h.create();
    await h.domain.persist();
    rmSync(join(h.userData, 'sessions.json'));
    mkdirSync(join(h.userData, 'sessions.json'));

    await expect(start(h, id)).rejects.toSatisfy((e: unknown) => isFault(e, 'unavailable'));
    expect(h.runtime.spawns).toHaveLength(0);
    expect(h.domain.sessions.get(id)).not.toHaveProperty('lastGeneration');
    expect(h.logs.some((line) => line.includes('write failed sessions.json'))).toBe(true);
  });

  it('waits for the launch seam and prepares the launch before spawning with the same ids', async () => {
    const h = harness();
    const id = await h.create();
    await start(h, id);
    const order = h.calls.filter((c) => /^(whenLaunchReady|prepareLaunch|spawn)/.test(c));
    expect(order).toEqual(['whenLaunchReady', 'prepareLaunch:1', 'spawn']);
    const call = h.runtime.spawns[0];
    expect(call?.spec.env?.CONDUIT_SESSION_TOKEN).toBe('t');
    expect(call?.labels).toMatchObject({
      'conduit.session': id,
      'conduit.instance': 'inst',
      'conduit.launch': call?.ids.launchId,
      'conduit.role': 'session',
    });
  });

  it('takes the history from ScrollbackPort once, before the spawn, and appends the relaunch marker to the prelude', async () => {
    const replay = {
      data: 'old history',
      replay: [{ length: 11, geometry: { cols: 80, rows: 30 } }],
    };
    const h = harness({ replay });
    const id = await h.create();
    const r = (await start(h, id)) as Started;
    expect(r.spawned).toBe(true);
    const marker = r.prelude?.data.slice(replay.data.length) ?? '';
    expect(r.prelude?.data.startsWith(replay.data)).toBe(true);
    expect(marker).toContain('session relaunched');
    expect(r.prelude?.replay).toEqual([...replay.replay, { length: marker.length }]);
    expect(h.calls.filter((c) => c === `replay:${id}`)).toHaveLength(1);
    expect(h.calls.indexOf(`replay:${id}`)).toBeLessThan(h.calls.indexOf('spawn'));
    // In the ring before the spawn without a term.show: the app writes it from the prelude.
    expect(h.recorded).toEqual([{ sessionId: id, data: marker }]);
    expect(h.calls.indexOf('record')).toBeLessThan(h.calls.indexOf('spawn'));
    // Never through show or TypingPort.
    expect(h.shown).toEqual([]);
    expect(h.written).toEqual([]);
  });

  it('a relaunch with no history still carries the marker in the prelude', async () => {
    const h = harness();
    const id = await h.create();
    await h.call('sessions.relaunch', { sessionIds: [id] });
    const r = (await start(h, id)) as Started;
    expect(r.prelude?.data).toContain('session relaunched');
    expect(h.shown).toEqual([]);
  });

  it("sizes the ConPTY padding from the pane's requested rows, else hc's default", async () => {
    const replay = { data: 'old', replay: [{ length: 3 }] };
    const h = harness({ replay, platform: 'win32' });
    const sized = await h.create();
    h.domain.resized(sized, { cols: 80, rows: 7 });
    const r = (await start(h, sized)) as Started;
    expect(r.prelude?.data.endsWith(`—\x1b[0m\r\n${'\r\n'.repeat(7)}`)).toBe(true);
    // No term.resize: the runtime's last size of the session's terminal.
    const known = await h.create();
    h.lastSizes.set(known, { cols: 80, rows: 9 });
    const k = (await start(h, known)) as Started;
    expect(k.prelude?.data.endsWith(`—\x1b[0m\r\n${'\r\n'.repeat(9)}`)).toBe(true);
    const unsized = await h.create();
    const w = (await start(h, unsized)) as Started;
    expect(w.prelude?.data.endsWith(`—\x1b[0m\r\n${'\r\n'.repeat(120)}`)).toBe(true);
  });

  it('a start queued before the first reconcile refuses a launch reconcile left unconfirmed', async () => {
    const h = harness({ reconciled: false });
    const id = await h.create();
    const pending = start(h, id);
    await new Promise((r) => setTimeout(r, 20));
    h.runtime.fire({ type: 'unconfirmed', sessionId: id, generation: 3, launchId: 'e'.repeat(32) });
    h.domain.adopted([]);
    expect(await pending).toEqual({
      ok: false,
      refusal: { reason: 'spawn_unconfirmed', launchId: 'e'.repeat(32) },
    });
    expect(h.runtime.spawns).toHaveLength(0);
  });

  it('takes no replay with scrollback persistence off, on the live and the finished path', async () => {
    const runtime = new FakeRuntime();
    const h = harness({
      runtime,
      replay: { data: 'x', replay: [{ length: 1 }] },
      files: {
        'server-settings.json': JSON.stringify({
          version: 1,
          settings: { scrollbackPersistence: false },
        }),
      },
    });
    const id = await h.create();
    expect(await start(h, id)).not.toHaveProperty('prelude');
    runtime.nextSpawn = async (c) => ({
      ok: true,
      launchId: c.ids.launchId,
      finished: { exitCode: 0, reason: 'exited', output: '' },
    });
    const other = await h.create();
    expect(await start(h, other)).toMatchObject({ prelude: { data: '', replay: [] } });
    expect(h.calls.some((c) => c.startsWith('replay:'))).toBe(false);
  });

  it('attaches a live session while stopping instead of refusing', async () => {
    const h = harness();
    const id = await h.create();
    await start(h, id);
    h.state.stopping = true;
    expect(await start(h, id)).toMatchObject({ ok: true, spawned: false, generation: 1 });
  });

  it('waits for the first reconcile before allocating, and attaches what it adopted', async () => {
    const h = harness({ reconciled: false });
    const id = await h.create();
    const pending = start(h, id);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.calls.some((c) => c.startsWith('prepareLaunch') || c === 'spawn')).toBe(false);
    const terminal = h.runtime.live(id, 4, 'd'.repeat(32), { cols: 80, rows: 24 });
    h.domain.adopted([
      {
        ...terminal,
        labels: {
          'conduit.session': id,
          'conduit.instance': 'inst',
          'conduit.generation': '4',
          'conduit.launch': 'd'.repeat(32),
          'conduit.role': 'session',
        },
      },
    ]);
    expect(await pending).toMatchObject({ ok: true, spawned: false, generation: 4 });
    expect(h.runtime.spawns).toHaveLength(0);
  });

  // see spec 2026-11-13-scheduler-auto-resume §4 "Server restarted between arm and fire".
  it('a job loaded before reconcile fires once its terminal is adopted', async () => {
    const first = harness();
    const id = await first.create();
    // Running when the server went down, as in a restart: its record is kept for reconcile.
    await first.call('sessions.start', { sessionId: id });
    await first.domain.persist();
    await first.domain.dispose();
    const now = Date.now();
    writeFileSync(
      join(first.userData, 'scheduler.json'),
      JSON.stringify({
        version: 2,
        jobs: [
          {
            id: 'tm-late',
            sessionId: id,
            origin: 'user',
            trigger: { kind: 'in', delayMs: 60_000 },
            action: { kind: 'send', message: 'late hello' },
            nextAt: now - 1_000,
            state: 'armed',
            attempts: 0,
            maxAttempts: 1,
            createdAt: now - 61_000,
            history: [],
            firedCount: 0,
          },
        ],
        episodes: [],
      }),
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const h = harness({ userData: first.userData, reconciled: false });
      const terminal = h.runtime.live(id, 4, 'd'.repeat(32), { cols: 80, rows: 24 });
      h.domain.adopted([
        {
          ...terminal,
          labels: {
            'conduit.session': id,
            'conduit.instance': 'inst',
            'conduit.generation': '4',
            'conduit.launch': 'd'.repeat(32),
            'conduit.role': 'session',
          },
        },
      ]);
      await vi.advanceTimersByTimeAsync(PTY_SETTLE_MS + 100);
      expect(h.submitted.map((x) => x.text)).toEqual(['late hello']);
    } finally {
      vi.useRealTimers();
    }
  });

  it("restores the user's captured XDG values into the session's env, an empty one included", async () => {
    const h = harness({
      env: {
        CONDUIT_USER_XDG_CAPTURED: '1',
        CONDUIT_USER_XDG_CONFIG_HOME: '/u/config',
        CONDUIT_USER_XDG_STATE_HOME: '',
        XDG_CONFIG_HOME: '/conduit/hc/config',
      },
    });
    const id = await h.create();
    await start(h, id);
    expect(h.runtime.spawns[0]?.spec.env).toMatchObject({
      XDG_CONFIG_HOME: '/u/config',
      XDG_STATE_HOME: '',
    });

    // Not captured: the server's XDG are the user's own and pass through as they are.
    const plain = harness({ env: { XDG_CONFIG_HOME: '/mine' } });
    const p = await plain.create();
    await start(plain, p);
    const env = plain.runtime.spawns[0]?.spec.env ?? {};
    expect(env.XDG_CONFIG_HOME).toBe('/mine');
    expect('XDG_STATE_HOME' in env).toBe(false);
  });

  it("starts a session's env from the server's, as node-pty did from the app's (M10)", async () => {
    const h = harness({
      env: {
        Path: '/fake-bin;/usr/bin',
        HOME: '/iso/home',
        CONDUIT_E2E_X: '1',
        HC_SESSION: 'conduit-abc',
        HC_TERMINAL_ID: 't3',
        VSCODE_PID: '9',
        TERM_PROGRAM: 'vscode',
        CONDUIT_HC_XDG_ISOLATED: '1',
        CONDUIT_USER_XDG_CAPTURED: '1',
        CONDUIT_USER_XDG_CONFIG_HOME: '',
        XDG_CONFIG_HOME: '',
      },
    });
    const id = await h.create();
    await start(h, id);
    const env = h.runtime.spawns[0]?.spec.env ?? {};
    expect(env).toMatchObject({
      Path: '/fake-bin;/usr/bin',
      HOME: '/iso/home',
      CONDUIT_E2E_X: '1',
      XDG_CONFIG_HOME: '',
    });
    const leaked = Object.keys(env).filter((k) =>
      /^(HC_|VSCODE_|CONDUIT_USER_XDG_|CONDUIT_HC_XDG_ISOLATED$|TERM_PROGRAM$)/i.test(k),
    );
    expect(leaked).toEqual([]);
  });

  it('a Windows terminal can call a program installed after the engine started', async () => {
    const h = harness({
      platform: 'win32',
      env: { Path: 'C:\\Windows', USERPROFILE: 'C:\\Users\\u' },
    });
    const id = await h.create();
    await h.domain.agents.start(id);
    expect(h.runtime.spawns[0]?.spec.env?.Path).toBe('C:\\Windows;C:\\Users\\u\\.local\\bin');
  });

  it('gives a bash terminal the PROMPT_COMMAND it would have inherited, ahead of the folder report', async () => {
    const h = harness({ env: { PROMPT_COMMAND: 'mine' } });
    await h.domain.dispose();
    const shell = h.deps.detectShells()[0];
    if (!shell) throw new Error('missing test shell');
    h.deps.detectShells = () => [{ ...shell, id: 'shell:bash' }];
    const domain = createDomain(h.deps);
    domain.adopted([]);
    const params = { agentId: 'shell:bash', home: h.home };
    const created = await domain.handle({ id: 1, method: 'sessions.create', params });
    if (!created || !('result' in created)) throw new Error('failed sessions.create');
    const { sessionId } = created.result as { sessionId: string };
    await domain.handle({ id: 2, method: 'sessions.start', params: { sessionId } });
    await domain.dispose();
    expect(h.runtime.spawns[0]?.spec.env?.PROMPT_COMMAND).toMatch(/^mine\nprintf /);
  });

  it('returns spawned:false for a live session with nothing before its launch: no prelude, no second run', async () => {
    const h = harness({ replay: { data: 'x', replay: [{ length: 1 }] } });
    const id = await h.create();
    await start(h, id);
    const again = (await start(h, id)) as Started;
    expect(again).toMatchObject({ ok: true, spawned: false, generation: 1 });
    expect(again.prelude).toBeUndefined();
    expect(h.runtime.spawns).toHaveLength(1);
  });

  it('a live start replays the ring before the launch, then a screen of padding', async () => {
    const geometry = { cols: 90, rows: 20 };
    const h = harness({
      platform: 'win32',
      before: { data: 'R1 marker', replay: [{ length: 9, geometry }] },
    });
    const id = await h.create();
    h.domain.resized(id, { cols: 50, rows: 3 });
    await start(h, id);
    const again = (await start(h, id)) as Started;
    expect(again).toMatchObject({ ok: true, spawned: false });
    expect(again.prelude).toEqual({
      data: `R1 marker${'\r\n'.repeat(3)}`,
      replay: [{ length: 9, geometry }, { length: 6 }],
    });
    expect(h.runtime.spawns).toHaveLength(1);
  });

  it('a live start replays nothing before the launch with scrollback persistence off', async () => {
    const h = harness({
      before: { data: 'R1', replay: [{ length: 2 }] },
      files: {
        'server-settings.json': JSON.stringify({
          version: 1,
          settings: { scrollbackPersistence: false },
        }),
      },
    });
    const id = await h.create();
    await start(h, id);
    const again = (await start(h, id)) as Started;
    expect(again.prelude).toBeUndefined();
  });

  it('shares one spawn between concurrent starts', async () => {
    const h = harness();
    const id = await h.create();
    const [a, b] = await Promise.all([start(h, id), start(h, id)]);
    expect(h.runtime.spawns).toHaveLength(1);
    expect([a, b].map((r) => r.ok && 'spawned' in r && r.spawned).sort()).toEqual([false, true]);
  });

  it('returns a finished start with its output as prelude and marks the session exited', async () => {
    const runtime = new FakeRuntime();
    runtime.nextSpawn = async (c) => ({
      ok: true,
      launchId: c.ids.launchId,
      finished: { exitCode: 3, reason: 'exited', output: 'done!' },
    });
    const h = harness({ runtime, replay: { data: 'bye', replay: [{ length: 3 }] } });
    const id = await h.create();
    const r = await start(h, id);
    expect(r).toMatchObject({ ok: true, finished: { exitCode: 3, reason: 'exited' } });
    const prelude = 'prelude' in r ? r.prelude : undefined;
    expect(prelude?.data.startsWith('bye')).toBe(true);
    expect(prelude?.replay[0]).toEqual({ length: 3 });
    // The program's final output follows the history and the marker, as its own run.
    expect(prelude?.data.endsWith('done!')).toBe(true);
    expect(prelude?.replay.at(-1)).toEqual({ length: 'done!'.length });
    // One replay per start: a second would record the neutralizer tail in the ring again.
    expect(h.calls.filter((c) => c === `replay:${id}`)).toHaveLength(1);
    expect((h.domain.sessions.get(id) ?? { status: '' }).status).toBe('exited');
  });

  it('refuses spawn_unconfirmed in the result and shows Retry state; a pane start never runs it twice', async () => {
    const runtime = new FakeRuntime();
    runtime.nextSpawn = async (c) => {
      runtime.fire({
        type: 'unconfirmed',
        sessionId: c.sessionId,
        generation: c.ids.generation,
        launchId: c.ids.launchId,
      });
      return { ok: false, refusal: { reason: 'spawn_unconfirmed', launchId: c.ids.launchId } };
    };
    const h = harness({ runtime });
    const id = await h.create();
    const r = await start(h, id);
    const launchId = h.runtime.spawns[0]?.ids.launchId;
    expect(r).toEqual({ ok: false, refusal: { reason: 'spawn_unconfirmed', launchId } });
    const view = h.domain.snapshot().sessions.find((s) => s.id === id);
    expect(view?.runtime.spawn).toBe('unconfirmed');
    expect(await start(h, id)).toEqual(r);
    expect(h.runtime.spawns).toHaveLength(1);
  });

  it('refuses server_stopping in the result', async () => {
    const runtime = new FakeRuntime();
    runtime.nextSpawn = async () => ({ ok: false, refusal: { reason: 'server_stopping' } });
    const h = harness({ runtime });
    const id = await h.create();
    expect(await start(h, id)).toEqual({ ok: false, refusal: { reason: 'server_stopping' } });
    expect(h.shown.some((s) => s.sessionId === id)).toBe(true);
  });

  it("handles hc's spawn_failed like a can't-start: line through show, stale, unresolvable", async () => {
    const runtime = new FakeRuntime();
    runtime.nextSpawn = async () => ({
      ok: false,
      refusal: { reason: 'spawn_failed', message: 'permission denied' },
    });
    const history = { data: 'old', replay: [{ length: 3 }] };
    const h = harness({ runtime, replay: history });
    const id = await h.create();
    const r = await start(h, id);
    expect(r).toMatchObject({ ok: false, refusal: { reason: 'unresolvable', command: 'sh' } });
    // The ring already holds the marker, so the pane gets the same prelude.
    const prelude = 'prelude' in r ? r.prelude : undefined;
    expect(prelude?.data).toBe(history.data + (h.recorded[0]?.data ?? ''));
    expect(h.shown.map((s) => s.data).join('')).toContain("can't start: permission denied");
    const view = h.domain.snapshot().sessions.find((s) => s.id === id);
    expect(view).toMatchObject({ status: 'stale', runtime: { spawn: 'none' } });
    expect(view?.startRefusal).toBeUndefined();
  });

  it("a refused start returns the stored history as prelude, replayed before the can't-start line", async () => {
    const history = { data: 'old', replay: [{ length: 3 }] };
    const h = harness({ replay: history, resolveCommand: () => undefined });
    const id = await h.create();
    expect(await start(h, id)).toEqual({
      ok: false,
      refusal: { reason: 'unresolvable', command: 'sh' },
      prelude: history,
    });
    expect(h.calls.indexOf(`replay:${id}`)).toBeLessThan(h.calls.indexOf('show'));
    expect(h.calls.filter((c) => c === `replay:${id}`)).toHaveLength(1);
  });

  it("shows the can't-start line through show and refuses unresolvable in the result", async () => {
    const h = harness({ resolveCommand: () => undefined });
    const id = await h.create();
    const r = await start(h, id);
    expect(r).toEqual({ ok: false, refusal: { reason: 'unresolvable', command: 'sh' } });
    expect(h.shown.find((s) => s.sessionId === id)?.data).toContain("can't start: sh not found");
    expect(h.runtime.spawns).toHaveLength(0);
    const view = h.domain.snapshot().sessions.find((s) => s.id === id);
    expect(view?.status).toBe('stale');
    expect(view?.startRefusal).toEqual({
      reason: 'unresolvable',
      command: 'sh',
    });
    expect(h.events).toContainEqual({
      type: 'sessions.changed',
      data: {
        sessions: expect.arrayContaining([
          expect.objectContaining({
            id,
            status: 'stale',
            startRefusal: { reason: 'unresolvable', command: 'sh' },
          }),
        ]),
      },
    });
  });

  it('refuses home-missing and command-invalid in the result', async () => {
    const h = harness();
    const home = join(h.userData, 'gone');
    mkdirSync(home);
    const id = await h.create({ home });
    await h.call('sessions.relaunch', { sessionIds: [id] });
    rmSync(home, { recursive: true });
    expect(await start(h, id)).toEqual({ ok: false, refusal: { reason: 'home-missing' } });
    expect(h.runtime.spawns).toHaveLength(0);
    expect(h.shown.some((s) => s.data.includes("can't start: home folder"))).toBe(true);

    // A saved open_terminal command that failed coercion is kept and refused at start.
    const bad = { id: 'cmd1', name: 'c', agentId: COMMAND_AGENT_ID, home: h.home, roots: [] };
    const c = harness({
      files: { 'sessions.json': JSON.stringify({ version: 1, sessions: [bad] }) },
    });
    expect(await start(c, 'cmd1')).toEqual({ ok: false, refusal: { reason: 'command-invalid' } });
    expect(c.runtime.spawns).toHaveLength(0);
    expect(c.shown.some((s) => s.data.includes('saved command is invalid'))).toBe(true);
  });

  it('shows role-brief banners through show before the spawn', async () => {
    const h = harness();
    const id = await h.create({
      agentId: 'claude',
      brief: { kind: 'text', text: 'Be a reviewer' },
    });
    // A brief whose stored copy is gone is dropped at launch with a banner.
    rmSync(join(h.userData, 'brief-store'), { recursive: true, force: true });
    await start(h, id);
    const banner = h.calls.indexOf('show');
    expect(banner).toBeGreaterThanOrEqual(0);
    expect(banner).toBeLessThan(h.calls.indexOf('spawn'));
    expect(h.written).toEqual([]);
  });
});

describe('server domain: sessions.create and MCP opens', () => {
  // Only the server's own routed-call path may name a remote opener; the app's copy is dropped.
  it("a person's sessions.create cannot set a remote opener's machineId", async () => {
    const h = harness();
    const r = (await h.call('sessions.create', {
      agentId: 'sh',
      home: h.home,
      openedBy: { handle: 'claude-3', sessionId: 'x', machineId: 'm-0000000a' },
    })) as { sessionId: string };
    expect(h.domain.sessions.get(r.sessionId)?.openedBy).toEqual({
      handle: 'claude-3',
      sessionId: 'x',
    });
  });

  it('refuses sessions.create as an RPC error', async () => {
    const h = harness();
    await expect(h.call('sessions.create', { agentId: 'nope', home: h.home })).rejects.toSatisfy(
      (e: unknown) => isFault(e, 'invalid'),
    );
    await expect(
      h.call('sessions.create', { agentId: 'sh', home: join(h.home, 'missing') }),
    ).rejects.toSatisfy((e: unknown) => isFault(e, 'invalid'));
  });

  it('refuses sessions.create with server_stopping while stopping, creating nothing', async () => {
    const h = harness({ stopping: true });
    await expect(h.call('sessions.create', { agentId: 'sh', home: h.home })).rejects.toSatisfy(
      (e: unknown) => isFault(e, 'server_stopping'),
    );
    expect(h.domain.sessions.list()).toHaveLength(0);
  });

  it('maps an unconfirmed MCP open to DomainOpenOutcome with the sessionId', async () => {
    const runtime = new FakeRuntime();
    runtime.nextSpawn = async (c) => ({
      ok: false,
      refusal: { reason: 'spawn_unconfirmed', launchId: c.ids.launchId },
    });
    const h = harness({ runtime });
    const caller = await h.create();
    const outcome = await h.domain.domain.openSession({
      callerSessionId: caller,
      openedBy: { handle: 'a1', sessionId: caller },
      home: h.home,
      label: 'worker',
      focus: false,
      launch: { kind: 'agent', agentId: 'sh' },
      closeWhenDone: false,
    });
    expect(outcome).toMatchObject({ ok: false, code: 'spawn_unconfirmed' });
    const sessionId = outcome.ok ? '' : 'sessionId' in outcome ? outcome.sessionId : '';
    expect(h.domain.sessions.get(sessionId)?.name).toBe('worker');
  });

  it('preserves an opener label against terminal titles', async () => {
    const h = harness();
    const caller = await h.create();
    const result = await h.domain.domain.openSession({
      callerSessionId: caller,
      openedBy: { handle: 'a1', sessionId: caller },
      home: h.home,
      label: 'worker',
      lockTitle: true,
      focus: false,
      launch: { kind: 'agent', agentId: 'sh' },
      closeWhenDone: false,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('open failed');
    expect(h.domain.sessions.get(result.sessionId)).toMatchObject({
      name: 'worker',
      titleLocked: true,
    });
  });

  it('maps MCP opens: ok with label, unknown_agent, server_stopping with nothing created', async () => {
    const h = harness();
    const caller = await h.create();
    const req = {
      callerSessionId: caller,
      openedBy: { handle: 'a1', sessionId: caller },
      home: h.home,
      label: 'w',
      focus: true,
      closeWhenDone: false,
    };
    const ok = await h.domain.domain.openSession({
      ...req,
      launch: { kind: 'agent', agentId: 'sh' },
    });
    expect(ok).toMatchObject({ ok: true, label: 'w' });
    expect(h.runtime.spawns).toHaveLength(1);
    expect(
      await h.domain.domain.openSession({ ...req, launch: { kind: 'agent', agentId: 'zz' } }),
    ).toMatchObject({ ok: false, code: 'unknown_agent' });
    const count = h.domain.sessions.list().length;
    h.state.stopping = true;
    expect(
      await h.domain.domain.openSession({ ...req, launch: { kind: 'agent', agentId: 'sh' } }),
    ).toMatchObject({ ok: false, code: 'server_stopping' });
    expect(h.domain.sessions.list()).toHaveLength(count);
  });
});

describe('server domain: close_when_done (CON-152)', () => {
  // Lets a fired exit's async close finish; a macrotask runs after every queued microtask.
  const settled = () => new Promise<void>((resolve) => setImmediate(resolve));
  const openWith = async (h: ReturnType<typeof harness>, closeWhenDone: boolean) => {
    const caller = await h.create();
    const out = await h.domain.domain.openSession({
      callerSessionId: caller,
      openedBy: { handle: 'a1', sessionId: caller },
      home: h.home,
      label: 'job',
      focus: false,
      launch: { kind: 'agent', agentId: 'sh' },
      closeWhenDone,
    });
    if (!out.ok || !('sessionId' in out)) throw new Error('open failed');
    await start(h, out.sessionId);
    return out.sessionId;
  };

  it('a program that exits closes its session once', async () => {
    const h = harness();
    const id = await openWith(h, true);
    h.runtime.fire({ type: 'exit', sessionId: id, generation: 1, code: 0, reason: 'exited' });
    await vi.waitFor(() => expect(h.domain.sessions.get(id)).toBeUndefined());
    expect(h.calls.filter((c) => c === `onSessionDeleted:${id}`)).toHaveLength(1);
  });

  it('the exit goes to the close owner, which closes the session', async () => {
    const h = harness();
    const id = await openWith(h, true);
    h.runtime.fire({ type: 'exit', sessionId: id, generation: 1, code: 0, reason: 'exited' });
    await vi.waitFor(() => expect(h.calls).toContain(`closeWhenDone:${id}`));
    await vi.waitFor(() => expect(h.domain.sessions.get(id)).toBeUndefined());
  });

  it('without the flag the exited session stays', async () => {
    const h = harness();
    const id = await openWith(h, false);
    h.runtime.fire({ type: 'exit', sessionId: id, generation: 1, code: 0, reason: 'exited' });
    await settled();
    expect(h.domain.sessions.get(id)?.status).toBe('exited');
  });

  it('a kill or a lost PTY does not close it', async () => {
    const h = harness();
    const killed = await openWith(h, true);
    h.runtime.fire({
      type: 'exit',
      sessionId: killed,
      generation: 1,
      code: null,
      reason: 'killed',
    });
    const lost = await openWith(h, true);
    h.runtime.fire({ type: 'exit', sessionId: lost, generation: 1, code: null, reason: 'lost' });
    await settled();
    expect(h.domain.sessions.get(killed)).toBeDefined();
    expect(h.domain.sessions.get(lost)).toBeDefined();
    expect(h.calls.some((c) => c.startsWith('closeWhenDone:'))).toBe(false);
  });
});

describe('server domain: restart, retry, discard, close', () => {
  it('relaunches only a still-dormant session when the captured generation is null', async () => {
    const h = harness();
    const dormant = await h.create();
    expect(
      await h.call('sessions.restart', { sessionId: dormant, expectedGeneration: null }),
    ).toEqual({ ok: true, sessionId: dormant });
    expect(h.calls).not.toContain(`retire:${dormant}`);
    const live = await h.create();
    await start(h, live);
    expect(await h.call('sessions.restart', { sessionId: live, expectedGeneration: null })).toEqual(
      { ok: false, sessionId: live, reason: 'staleGeneration' },
    );
    expect(h.calls).not.toContain(`retire:${live}`);
  });

  it('refuses a dormant restart while a launch is unconfirmed', async () => {
    const runtime = new FakeRuntime();
    runtime.nextSpawn = async (c) => ({
      ok: false,
      refusal: { reason: 'spawn_unconfirmed', launchId: c.ids.launchId },
    });
    const h = harness({ runtime });
    const id = await h.create();
    await start(h, id);
    expect(await h.call('sessions.restart', { sessionId: id, expectedGeneration: null })).toEqual({
      ok: false,
      sessionId: id,
      reason: 'staleGeneration',
    });
    expect(h.calls).not.toContain(`retire:${id}`);
  });

  it('only restarts the expected live generation', async () => {
    const h = harness();
    const id = await h.create();
    await start(h, id);
    expect(await h.call('sessions.restart', { sessionId: id, expectedGeneration: 2 })).toEqual({
      ok: false,
      sessionId: id,
      reason: 'staleGeneration',
    });
    expect(h.calls).not.toContain(`retire:${id}`);
    expect(await h.call('sessions.restart', { sessionId: id, expectedGeneration: 0 })).toEqual({
      ok: false,
      sessionId: id,
      reason: 'staleGeneration',
    });
    expect(h.domain.snapshot().sessions.find((s) => s.id === id)?.restartSeq).toBeUndefined();
    expect(await h.call('sessions.restart', { sessionId: id, expectedGeneration: 1 })).toEqual({
      ok: true,
      sessionId: id,
    });
    expect(h.calls).toContain(`retire:${id}`);
  });

  it('restart retires the terminal, bumps restartSeq and keeps the status running', async () => {
    const h = harness();
    const id = await h.create();
    await start(h, id);
    const r = await h.call('sessions.restart', { sessionId: id });
    expect(r).toEqual({ ok: true, sessionId: id });
    expect(h.calls).toContain(`retire:${id}`);
    expect(h.calls).not.toContain(`kill:${id}`);
    const view = h.domain.snapshot().sessions.find((s) => s.id === id);
    expect(view?.status).toBe('running');
    expect(view?.restartSeq).toBe(1);
    // The remounted pane's start is the spawn, with a new generation.
    const again = (await start(h, id)) as Started;
    expect(again.spawned).toBe(true);
    expect(again.generation).toBe(2);
  });

  it('retryLaunch is a new launch; discardLaunch discards through C1', async () => {
    const runtime = new FakeRuntime();
    runtime.nextSpawn = async (c) => ({
      ok: false,
      refusal: { reason: 'spawn_unconfirmed', launchId: c.ids.launchId },
    });
    const h = harness({ runtime });
    const id = await h.create();
    await start(h, id);
    const firstLaunch = runtime.spawns[0]?.ids.launchId;
    runtime.nextSpawn = undefined;
    const retried = (await h.call('sessions.retryLaunch', { sessionId: id })) as Started;
    expect(retried).toMatchObject({ ok: true, spawned: true, generation: 2 });
    expect(runtime.spawns[1]?.ids.launchId).not.toBe(firstLaunch);

    const other = await h.create();
    runtime.nextSpawn = async (c) => ({
      ok: false,
      refusal: { reason: 'spawn_unconfirmed', launchId: c.ids.launchId },
    });
    await start(h, other);
    const launchId = runtime.spawns[2]?.ids.launchId;
    await h.call('sessions.discardLaunch', { sessionId: other });
    expect(h.calls).toContain(`discardLaunch:${other}:${launchId}`);
    expect(h.domain.snapshot().sessions.find((s) => s.id === other)?.runtime.spawn).toBe('none');
  });

  it('sessions.remove and DomainPort.closeSession share one close', async () => {
    const h = harness();
    const a = await h.create();
    const b = await h.create();
    await start(h, a);
    await start(h, b);
    await h.call('sessions.remove', { sessionId: a });
    expect(await h.domain.domain.closeSession(b, {})).toEqual({ ok: true });
    for (const id of [a, b]) {
      expect(h.calls).toContain(`kill:${id}`);
      expect(h.calls).toContain(`onSessionDeleted:${id}`);
      expect(h.calls).toContain(`forget:${id}`);
      expect(h.domain.sessions.get(id)).toBeUndefined();
    }
    expect(await h.domain.domain.closeSession(a, {})).toMatchObject({
      ok: false,
      code: 'unknown_session',
    });
  });

  it('stops the program of a session that closes itself only once it has its answer', async () => {
    const answer = Promise.withResolvers<void>();
    const h = harness({ closeHeard: () => answer.promise });
    const id = await h.create();
    await start(h, id);
    // The window's close can come before its answer to the call does.
    const closed = h.call('sessions.remove', { sessionId: id });
    await new Promise((r) => setImmediate(r));
    expect(h.calls).not.toContain(`kill:${id}`);
    answer.resolve();
    await closed;
    expect(h.calls).toContain(`kill:${id}`);
    expect(h.domain.sessions.get(id)).toBeUndefined();
  });

  it('closing an unconfirmed session discards its launch instead of killing', async () => {
    const runtime = new FakeRuntime();
    runtime.nextSpawn = async (c) => ({
      ok: false,
      refusal: { reason: 'spawn_unconfirmed', launchId: c.ids.launchId },
    });
    const h = harness({ runtime });
    const id = await h.create();
    await start(h, id);
    await h.domain.domain.closeSession(id, {});
    expect(h.calls.some((c) => c.startsWith(`discardLaunch:${id}:`))).toBe(true);
    expect(h.calls).not.toContain(`kill:${id}`);
  });
});

describe('server domain: request validation', () => {
  it('answers a mutation of an unknown session not-ok, per C2', async () => {
    const h = harness();
    for (const mutation of [
      { op: 'rename', name: 'x' },
      { op: 'setIconOverride', icon: 'a' },
    ])
      expect(await h.call('sessions.mutate', { sessionId: 'nope', mutation })).toEqual({
        ok: false,
        reason: 'unknown-session',
      });
  });

  it('refuses non-string ids as invalid', async () => {
    const h = harness();
    const requests: [string, Record<string, unknown>][] = [
      ['timers.cancel', { id: 5 }],
      ['timers.renew', { id: 5 }],
      ['projects.delete', { id: 3 }],
      ['projects.rename', { id: 3, name: 'n' }],
      ['sessions.relaunch', { sessionIds: [1] }],
    ];
    for (const [method, params] of requests)
      await expect(h.call(method, params)).rejects.toSatisfy((e: unknown) => isFault(e, 'invalid'));
  });

  it('ignores a late runtime event for a closed session', async () => {
    const h = harness();
    const id = await h.create();
    await start(h, id);
    await h.call('sessions.remove', { sessionId: id });
    await vi.waitFor(() =>
      expect(
        h.events.some(
          (e) =>
            e.type === 'sessions.changed' &&
            (e.data as { sessions: { id: string }[] }).sessions.length === 0,
        ),
      ).toBe(true),
    );
    const before = h.types().length;
    h.runtime.fire({ type: 'status', sessionId: id, status: { state: 'working' } });
    await new Promise((r) => setTimeout(r, 200));
    expect(h.types().slice(before)).toEqual([]);
  });
});

describe('server domain: exit codes and dropped roots', () => {
  it('sets exitCode with the transition to exited, from exit and from a finished spawn', async () => {
    const runtime = new FakeRuntime();
    const h = harness({ runtime });
    const id = await h.create();
    await start(h, id);
    const view = () => h.domain.snapshot().sessions.find((s) => s.id === id);
    expect(view()).not.toHaveProperty('exitCode');
    h.runtime.terminals.delete(id);
    h.runtime.fire({ type: 'exit', sessionId: id, generation: 1, code: 7, reason: 'exited' });
    expect(view()).toMatchObject({ status: 'exited', exitCode: 7 });
    // The next run clears it; a finished spawn sets it.
    runtime.nextSpawn = async (c) => ({
      ok: true,
      launchId: c.ids.launchId,
      finished: { exitCode: null, reason: 'killed', output: '' },
    });
    await start(h, id);
    expect(view()).toMatchObject({ status: 'exited', exitCode: null });
    runtime.nextSpawn = undefined;
    await start(h, id);
    expect(view()).not.toHaveProperty('exitCode');
  });

  it('returns the requested roots it dropped from sessions.create, keeping a missing one', async () => {
    const h = harness();
    const dir = join(h.userData, 'dir');
    mkdirSync(dir);
    const gone = join(h.userData, 'gone');
    const r = (await h.call('sessions.create', {
      agentId: 'sh',
      home: h.home,
      roots: [h.home, dir, dir, gone],
    })) as { sessionId: string; droppedRoots?: { path: string }[] };
    expect(r.droppedRoots?.map((d) => d.path)).toEqual([h.home, dir]);
    expect(h.domain.sessions.get(r.sessionId)).toMatchObject({
      roots: [dir, gone],
      missingRoots: [gone],
    });
  });
});

describe("server domain: sessions.start mode 'view'", () => {
  const viewStart = async (h: ReturnType<typeof harness>, sessionId: string, mode: unknown) =>
    (await h.call('sessions.start', { sessionId, mode })) as SessionStartResult;
  const history = { data: 'old output', replay: [{ length: 10 }] };

  const exitedSession = async (h: ReturnType<typeof harness>, code: number | null) => {
    const id = await h.create();
    await start(h, id);
    h.runtime.terminals.delete(id);
    h.runtime.fire({ type: 'exit', sessionId: id, generation: 1, code, reason: 'exited' });
    expect(h.domain.sessions.get(id)?.status).toBe('exited');
    return id;
  };

  it('an exited session: the stored history and exit code, with no spawn, record, show or status change', async () => {
    const h = harness({ replay: history });
    const id = await exitedSession(h, 7);
    const spawns = h.runtime.spawns.length;
    const recorded = h.recorded.length;
    const coldReplays = h.calls.filter((c) => c.startsWith('replay:')).length;
    const r = await viewStart(h, id, 'view');
    expect(r).toEqual({ ok: true, viewed: { exitCode: 7 }, prelude: history });
    expect(h.runtime.spawns).toHaveLength(spawns);
    expect(h.recorded).toHaveLength(recorded);
    expect(h.calls.filter((c) => c.startsWith('replay:'))).toHaveLength(coldReplays);
    expect(h.calls.filter((c) => c === `view:${id}`)).toHaveLength(1);
    expect(h.shown).toEqual([]);
    expect(h.domain.sessions.get(id)?.status).toBe('exited');
    // Viewing again is the same paint: nothing was added to replay twice.
    expect(await viewStart(h, id, 'view')).toEqual(r);
  });

  it('with no stored history: an empty paint, and a null exit code when none is known', async () => {
    const h = harness();
    const id = await exitedSession(h, null);
    expect(await viewStart(h, id, 'view')).toEqual({
      ok: true,
      viewed: { exitCode: null },
      prelude: { data: '', replay: [] },
    });
    expect(h.runtime.spawns).toHaveLength(1);
  });

  it('takes no replay with scrollback persistence off', async () => {
    const h = harness({
      replay: history,
      files: {
        'server-settings.json': JSON.stringify({
          version: 1,
          settings: { scrollbackPersistence: false },
        }),
      },
    });
    const id = await exitedSession(h, 0);
    expect(await viewStart(h, id, 'view')).toMatchObject({ prelude: { data: '', replay: [] } });
    expect(h.calls.some((c) => c.startsWith('view:'))).toBe(false);
  });

  it('a live session attaches as a run start does', async () => {
    const h = harness();
    const id = await h.create();
    await start(h, id);
    expect(await viewStart(h, id, 'view')).toMatchObject({
      ok: true,
      spawned: false,
      generation: 1,
    });
    expect(h.runtime.spawns).toHaveLength(1);
  });

  it('never spawns a session that is not live, whatever its status says', async () => {
    const h = harness();
    const id = await h.create();
    await h.call('sessions.relaunch', { sessionIds: [id] });
    expect(await viewStart(h, id, 'view')).toMatchObject({ ok: true, viewed: {} });
    expect(h.runtime.spawns).toHaveLength(0);
  });

  it("an absent or unknown mode is 'run' (an older app's start spawns as before)", async () => {
    const h = harness();
    const a = await exitedSession(h, 1);
    expect(await viewStart(h, a, undefined)).toMatchObject({ ok: true, spawned: true });
    const b = await exitedSession(h, 1);
    expect(await viewStart(h, b, 'later')).toMatchObject({ ok: true, spawned: true });
    const c = await exitedSession(h, 1);
    expect(await viewStart(h, c, 'run')).toMatchObject({ ok: true, spawned: true });
  });

  it('refuses a missing session as not_found', async () => {
    const h = harness();
    await expect(viewStart(h, 'nope', 'view')).rejects.toSatisfy((e: unknown) =>
      isFault(e, 'not_found'),
    );
  });
});

describe('server domain: open_session model (CON-148)', () => {
  it('launches the model flag and a relaunch of the persisted session uses it again', async () => {
    const h = harness();
    const caller = await h.create();
    const out = await h.domain.domain.openSession({
      callerSessionId: caller,
      openedBy: { handle: 'a1', sessionId: caller },
      home: h.home,
      label: 'w',
      focus: false,
      launch: { kind: 'agent', agentId: 'claude' },
      closeWhenDone: false,
      model: 'opus',
    });
    if (!out.ok || !('sessionId' in out)) throw new Error('open failed');
    expect(h.domain.sessions.get(out.sessionId)?.model).toBe('opus');
    await h.call('sessions.relaunch', { sessionIds: [out.sessionId] });
    await start(h, out.sessionId);
    const args = h.runtime.spawns[0]?.spec.args ?? [];
    expect(args[args.indexOf('--model') + 1]).toBe('opus');
  });
});

it('the domain fake exposes a live observer and returns null for a missing session', async () => {
  const runtime = new FakeRuntime();
  expect(await runtime.observe('missing')).toBeNull();
  runtime.live('s1', 1, 'launch', { cols: 90, rows: 30 });
  const observer = await runtime.observe('s1');
  expect(observer).toMatchObject({ firstPaint: '', size: { cols: 90, rows: 30 } });
  observer?.close();
});

describe('server domain: native launch commitment', () => {
  const intent = { family: 'claude', optedIn: true, requested: { mode: 'plan' } } as const;

  it('selects and durably records the same launch before reservation and dispatch', async () => {
    const h = harness();
    const id = await h.create({ agentId: 'claude' });
    h.deps.launch.prepareNativeLaunch = (_id, _def, spec) => {
      h.calls.push('prepareNativeLaunch');
      return {
        ok: true,
        spec: { ...spec, args: ['--permission-mode', 'plan', ...spec.args] },
        intent,
      };
    };
    const prepare = h.deps.launch.prepareLaunch;
    h.deps.launch.prepareLaunch = (...args) => {
      const { generation, launchId } = args[3];
      const raw = persisted(h.userData).sessions.find((s) => s.id === id);
      expect(raw).toMatchObject({
        lastGeneration: generation,
        nativeLaunch: { version: 1, generation, launchId, intent },
      });
      return prepare(...args);
    };
    expect(await start(h, id)).toMatchObject({ ok: true, generation: 1 });
    expect(h.calls.filter((c) => /^(prepare|spawn)/.test(c))).toEqual([
      'prepareNativeLaunch',
      'prepareLaunch:1',
      'spawn',
    ]);
    expect(h.runtime.spawns[0]?.spec.args.slice(0, 2)).toEqual(['--permission-mode', 'plan']);
    expect(h.domain.snapshot().sessions[0]).not.toHaveProperty('nativeLaunch');
    expect(h.domain.sessions.nativeLaunchOf(id)).toMatchObject({
      version: 1,
      generation: 1,
      intent,
    });
  });

  it('publishes only a typed native refusal and clears it after a successful launch', async () => {
    const h = harness();
    const id = await h.create({ agentId: 'claude' });
    h.deps.launch.prepareNativeLaunch = () => ({ ok: false, problem: 'conflict' });
    expect(await start(h, id)).toMatchObject({
      ok: false,
      refusal: { reason: 'native_permissions', problem: 'conflict' },
    });
    expect(h.domain.snapshot().sessions.find((s) => s.id === id)?.startRefusal).toEqual({
      reason: 'native_permissions',
      problem: 'conflict',
    });
    h.deps.launch.prepareNativeLaunch = (_id, _def, spec) => ({ ok: true, spec, intent });
    expect(await start(h, id)).toMatchObject({ ok: true });
    expect(h.domain.snapshot().sessions.find((s) => s.id === id)?.startRefusal).toBeUndefined();
  });

  it('clears a native refusal when a later real spawn fails for another reason', async () => {
    const h = harness();
    const id = await h.create({ agentId: 'claude' });
    h.deps.launch.prepareNativeLaunch = () => ({ ok: false, problem: 'conflict' });
    await start(h, id);
    expect(h.domain.snapshot().sessions.find((s) => s.id === id)?.startRefusal?.reason).toBe(
      'native_permissions',
    );
    h.deps.launch.prepareNativeLaunch = (_id, _def, spec) => ({ ok: true, spec, intent });
    h.runtime.nextSpawn = async () => ({
      ok: false,
      refusal: { reason: 'spawn_failed', message: 'unrelated failure' },
    });
    expect(await start(h, id)).toMatchObject({ ok: false, refusal: { reason: 'unresolvable' } });
    expect(h.domain.snapshot().sessions.find((s) => s.id === id)?.startRefusal).toBeUndefined();
  });

  it('returns a typed failed open with the created pane id before any reservation', async () => {
    const h = harness();
    h.deps.launch.prepareNativeLaunch = () => ({ ok: false, problem: 'conflict' });
    const result = await h.domain.domain.openSession({
      callerSessionId: null,
      openedBy: { handle: 'remote', machineId: 'm-1' },
      home: h.home,
      label: 'Test',
      focus: false,
      launch: { kind: 'agent', agentId: 'claude' },
      closeWhenDone: false,
    });
    expect(result).toMatchObject({ ok: false, code: 'open_failed', sessionId: expect.any(String) });
    if (!('sessionId' in result)) throw new Error('created pane id missing');
    expect(h.domain.sessions.get(result.sessionId)?.status).toBe('stale');
    expect(h.shown).toContainEqual({
      sessionId: result.sessionId,
      data: expect.stringContaining('conflict'),
    });
    expect(h.domain.sessions.get(result.sessionId)).not.toHaveProperty('lastGeneration');
    expect(h.calls.some((c) => c.startsWith('prepareLaunch'))).toBe(false);
    expect(h.runtime.spawns).toHaveLength(0);
  });

  it('a failed native retry leaves the previous launch eligible for late adoption', async () => {
    const h = harness();
    const id = await h.create({ agentId: 'claude' });
    h.deps.launch.prepareNativeLaunch = (_id, _def, spec) => ({ ok: true, spec, intent });
    const tokenFile = join(h.userData, 'conduit-mcp', 'tokens.json');
    const store = createPersistentTokenStore({ file: tokenFile });
    const prepare = h.deps.launch.prepareLaunch;
    h.deps.launch.prepareLaunch = (...args) => {
      store.reserve(args[0], args[3]);
      return prepare(...args);
    };
    h.runtime.nextSpawn = async ({ ids }) => {
      await store.markUnconfirmed(ids.launchId);
      return { ok: false, refusal: { reason: 'spawn_unconfirmed', launchId: ids.launchId } };
    };
    expect(await start(h, id)).toMatchObject({
      ok: false,
      refusal: { reason: 'spawn_unconfirmed' },
    });
    const prior = h.runtime.spawns[0]?.ids;
    if (!prior) throw new Error('initial spawn was not dispatched');
    const path = join(h.userData, 'sessions.json');
    const previous = readFileSync(path, 'utf8');
    const previousToken = readFileSync(tokenFile, 'utf8');
    rmSync(path);
    mkdirSync(path);

    const retry = await h.call('sessions.retryLaunch', { sessionId: id });
    expect(retry).toMatchObject({
      ok: false,
      refusal: { reason: 'native_permissions', problem: 'save-failed' },
    });
    expect(h.calls.filter((c) => c.startsWith('prepareLaunch'))).toEqual(['prepareLaunch:1']);
    expect(h.runtime.spawns).toHaveLength(1);
    expect(h.domain.sessions.get(id)).toMatchObject({ lastGeneration: 1 });
    expect(h.domain.sessions.nativeLaunchOf(id)).toMatchObject({ ...prior, intent });
    expect(readFileSync(tokenFile, 'utf8')).toBe(previousToken);
    expect(store.rows()).toMatchObject({
      state: 'loaded',
      rows: [{ ...prior, state: 'unconfirmed', hcAddress: null }],
    });
    rmSync(path, { recursive: true });
    writeFileSync(path, previous);

    const rh = await runtimeHarness({ tokens: store });
    try {
      rh.fake.terminals.push({
        address: 'late-address',
        name: prior.launchId,
        labels: hcLabelsFor(id, prior),
        argv: ['node'],
        cwd: '/work',
        state: 'live',
        created_ms: 1,
        screen: 'exact',
        cols: 80,
        rows: 24,
      });
      const adopted = await rh.runtime.reconcile();
      expect(adopted).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sessionId: id,
            generation: prior.generation,
          }),
        ]),
      );
      expect(rh.runtime.get(id)).toMatchObject({
        sessionId: id,
        generation: prior.generation,
        launchId: prior.launchId,
        target: { terminal: 'late-address' },
      });
      expect(store.rows()).toMatchObject({
        state: 'loaded',
        rows: [{ ...prior, state: 'live', hcAddress: 'late-address' }],
      });
      expect(
        rh.fake.calls.filter((c) => c.method === 'terminal.run' || c.method === 'terminal.kill'),
      ).toEqual([]);
    } finally {
      await rh.close();
    }
  });
});

it('carries the pending rules of the opener into its new agent', async () => {
  const h = harness();
  const caller = await h.create();
  const opener = h.domain.sessions.get(caller);
  if (!opener) throw Error('Expected the opener to be present');
  opener.rulesFrom = null;
  const result = await h.domain.domain.openSession({
    callerSessionId: caller,
    openedBy: { handle: 'a1', sessionId: caller },
    home: h.home,
    label: undefined,
    focus: false,
    launch: { kind: 'agent', agentId: 'sh' },
    closeWhenDone: false,
  });
  if (!result.ok) throw Error('Expected the agent to open');
  expect(h.domain.sessions.get(result.sessionId)?.rulesFrom).toBeNull();
});

describe('remote action access checks inside the Domain', () => {
  it('checks a restart after the conversation check, before retiring the terminal', async () => {
    const stopped = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const { adapter } = fakeIdentity();
    let pause = false;
    const h = harness({
      identityAdapters: [
        {
          ...adapter,
          async exists(...args) {
            if (pause) {
              stopped.resolve();
              await release.promise;
            }
            return adapter.exists(...args);
          },
        },
      ],
    });
    const sessionId = await h.create({ agentId: 'claude' });
    await start(h, sessionId);
    await vi.waitFor(() => expect(h.domain.sessions.get(sessionId)?.conversationRef).toBeTruthy());
    const generation = h.runtime.get(sessionId)?.generation;
    let allowed = true;
    pause = true;
    const restarting = h.domain.handle(
      {
        id: 1,
        method: 'sessions.restart',
        params: { sessionId, expectedGeneration: generation },
      },
      () => allowed,
    );
    await stopped.promise;
    allowed = false;
    release.resolve();
    const answer = await restarting;
    expect(answer).toMatchObject({ error: { message: 'access-ended' } });
    expect(h.runtime.calls).not.toContain(`retire:${sessionId}`);
    expect(h.runtime.get(sessionId)?.generation).toBe(generation);
  });

  it('passes a batch relaunch guard through to its background start', async () => {
    const h = harness();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const sessionId = await h.create();
    await start(h, sessionId);
    await h.runtime.kill(sessionId);
    h.runtime.fire({ type: 'exit', sessionId, generation: 1, code: 0, reason: 'exited' });
    await vi.waitFor(() => expect(h.domain.sessions.get(sessionId)?.status).not.toBe('running'));
    const before = h.runtime.spawns.length;
    h.deps.launch.whenLaunchReady = async () => {
      entered.resolve();
      await release.promise;
    };
    let allowed = true;
    const running = h.domain.handle(
      {
        id: 1,
        method: 'sessions.relaunch',
        params: { sessionIds: [sessionId], background: true },
      },
      () => allowed,
    );
    await entered.promise;
    allowed = false;
    release.resolve();
    expect(await running).toEqual({ result: { relaunched: [] } });
    expect(h.runtime.spawns).toHaveLength(before);
  });

  it.each(['before text', 'before Enter'])(
    'rechecks timer access %s without duplicating text',
    async (stage) => {
      const h = harness({ e2e: true });
      await h.domain.dispose();
      let access: 'ok' | 'stale' = 'ok';
      h.deps.canSendTimer = () => access;
      const bytes: string[] = [];
      let attempts = 0;
      h.deps.typing.submit = async (_sessionId, text, options) => {
        attempts += 1;
        if (attempts === 1 && stage === 'before text') access = 'stale';
        if ((await options?.beforeText?.()) === false) return 'gate-closed';
        bytes.push(text);
        if (attempts === 1 && stage === 'before Enter') access = 'stale';
        if ((await options?.beforeEnter?.()) === false) return 'withheld';
        bytes.push('\r');
        return 'submitted';
      };
      const domain = createDomain(h.deps);
      try {
        domain.adopted([]);
        const created = await domain.handle({
          id: 0,
          method: 'sessions.create',
          params: { agentId: 'claude', home: h.home },
        });
        if (!created || !('result' in created)) throw Error('Session could not be created');
        const { sessionId } = created.result as { sessionId: string };
        await domain.handle({ id: 1, method: 'sessions.start', params: { sessionId } });
        await domain.editTimer(
          {
            type: 'timer:set',
            schedule: {
              sessionId,
              message: 'send exactly once',
              trigger: { kind: 'in', delayMs: 60_000 },
            },
          },
          { person: 'Sam', device: 'browser' },
        );
        await domain.handle({
          id: 2,
          method: 'timers.test',
          params: { op: 'advance', ms: 61_000 },
        });
        const schedules = () => domain.snapshot().timers.schedules;
        await vi.waitFor(() => {
          expect(schedules()[0].state).toBe(stage === 'before text' ? 'waiting' : 'done');
          expect(bytes).toEqual(stage === 'before text' ? [] : ['send exactly once']);
        });
        access = 'ok';
        domain.recheckTimers();
        domain.recheckTimers();
        await vi.waitFor(() => {
          expect(schedules()[0].state).toBe('done');
          expect(bytes).toEqual(
            stage === 'before text' ? ['send exactly once', '\r'] : ['send exactly once'],
          );
        });
      } finally {
        await domain.dispose();
      }
    },
  );
});
