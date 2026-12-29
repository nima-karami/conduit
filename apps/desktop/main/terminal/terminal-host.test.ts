import { describe, expect, it, vi } from 'vitest';
import type {
  AppSessionView,
  ServerMethods,
} from '../../../../packages/workspace/contracts/server-protocol';
import {
  APP_ATTACH_HISTORY_LINES,
  type TerminalLinkEvents,
  type TerminalLinkFactory,
} from '../../../../packages/workspace/contracts/terminal-link';
import type { HostToWebview } from '../../../../packages/workspace/protocol';
import { createTerminalHost } from './terminal-host';

type StartResult = ServerMethods['sessions.start']['result'];
const TARGET = { hcSession: 'conduit-abc', terminal: 't1' };
const START = { type: 'term:start', sessionId: 's1', cols: 80, rows: 24 } as const;
const paint = (data: string) => ({ data, replay: [{ length: data.length }] });

const view = (over: Partial<AppSessionView> = {}): AppSessionView => ({
  id: 's1',
  name: 's1',
  agentId: 'claude',
  home: '/w',
  roots: [],
  status: 'running',
  createdAt: 0,
  lastActiveAt: 0,
  attentionReason: null,
  completions: 0,
  runtime: { generation: 1, spawn: 'live', reportedStatus: null, lastSize: null },
  ...over,
});

const flush = () => new Promise((r) => setTimeout(r, 0));

function rig(
  results: StartResult[],
  opts: {
    connected?: boolean;
    firstPaint?: string;
    attachWaitsFor?: () => Promise<void> | undefined;
  } = {},
) {
  const trace: string[] = [];
  const sent: HostToWebview[] = [];
  const attaches: { history: number; events: TerminalLinkEvents; closed: boolean }[] = [];
  const params: unknown[] = [];
  let connected = opts.connected ?? true;
  let views: AppSessionView[] = [view()];
  const client = {
    call: async (m: string, p?: unknown) => {
      params.push(p);
      trace.push(`call:${m}`);
      const r = results.shift();
      if (!r) throw new Error('no scripted result');
      return r;
    },
    notify: (n: string, p: unknown) => {
      trace.push(`notify:${n}`);
      if (n === 'term.input') trace.push(JSON.stringify(p));
      return true;
    },
  };
  const links: TerminalLinkFactory = {
    attach: async (sessionId, _target, _size, history, events) => {
      trace.push(`attach:${history}`);
      const a = { history, events, closed: false };
      attaches.push(a);
      await opts.attachWaitsFor?.();
      return {
        sessionId,
        firstPaint: paint(opts.firstPaint ?? 'SCREEN'),
        close: () => {
          a.closed = true;
        },
      };
    },
  };
  const host = createTerminalHost({
    client: () => (connected ? (client as never) : null),
    links,
    store: {
      get: (id) => views.find((v) => v.id === id),
      generationOf: (id) => views.find((v) => v.id === id)?.runtime.generation ?? null,
    },
    sendToOwner: (_id, m) => {
      sent.push(m);
      if (m.type === 'term:data') trace.push(`data:${m.data}${m.replay ? ':replay' : ''}`);
      if (m.type === 'term:exit') trace.push(`exit:${m.code}`);
    },
    log: () => {},
  });
  return {
    host,
    trace,
    sent,
    attaches,
    params,
    setViews: (v: AppSessionView[]) => {
      const prev = views;
      views = v;
      return prev;
    },
    setConnected: (v: boolean) => {
      connected = v;
    },
  };
}

const live = (over: Partial<Extract<StartResult, { target: unknown }>> = {}): StartResult => ({
  ok: true,
  target: TARGET,
  generation: 1,
  spawned: false,
  ...over,
});

const controlSent = (r: ReturnType<typeof rig>) =>
  r.sent.flatMap((m) => (m.type === 'term:control' ? [m.event] : []));

describe('who is in control', () => {
  const guest = { t: 'control', person: 'guest', you: false } as const;
  const asks = { t: 'asked', person: 'guest', until: Date.now() + 30_000 } as const;

  it('a window that opens the terminal later hears it too', async () => {
    const r = rig([live()]);
    r.host.controlled({ sessionId: 's1', event: guest });
    r.host.controlled({ sessionId: 's1', event: asks });
    r.sent.length = 0;
    await r.host.start(START);
    expect(controlSent(r)).toEqual([guest, asks]);
  });

  it('a question that is over is not shown again', async () => {
    const r = rig([live()]);
    r.host.controlled({ sessionId: 's1', event: asks });
    r.host.controlled({ sessionId: 's1', event: { ...asks, until: 0 } });
    r.sent.length = 0;
    await r.host.start(START);
    expect(controlSent(r)).toEqual([]);
  });

  it('a lost server takes it all back, since the next one may be too old to say it', () => {
    const r = rig([]);
    r.host.controlled({ sessionId: 's1', event: guest });
    r.host.controlled({ sessionId: 's1', event: asks });
    r.sent.length = 0;
    r.host.serverLost();
    expect(controlSent(r)).toEqual([
      { ...asks, until: 0 },
      { t: 'control', person: null, you: false },
    ]);
  });
});

describe('terminal-host', () => {
  it('resize and facts are sent before sessions.start', async () => {
    const r = rig([live()]);
    r.host.facts('s1', { fg: '#fff', bg: '#000' });
    r.trace.length = 0;
    await r.host.start(START);
    expect(r.trace.slice(0, 3)).toEqual([
      'notify:term.resize',
      'notify:term.facts',
      'call:sessions.start',
    ]);
  });

  it('spawned:false attaches with no prelude', async () => {
    const r = rig([live()]);
    await r.host.start(START);
    expect(r.trace).toEqual([
      'notify:term.resize',
      'call:sessions.start',
      `attach:${APP_ATTACH_HISTORY_LINES}`,
      'data:SCREEN:replay',
    ]);
  });

  it('spawned:false writes the earlier runs before the observer attach', async () => {
    const r = rig([live({ prelude: paint('EARLIER') })]);
    await r.host.start(START);
    expect(r.trace).toEqual([
      'notify:term.resize',
      'call:sessions.start',
      'data:EARLIER:replay',
      `attach:${APP_ATTACH_HISTORY_LINES}`,
      'data:SCREEN:replay',
    ]);
  });

  it('retryLaunch on a mounted pane takes the start path with sessions.retryLaunch', async () => {
    const r = rig([{ ok: false, refusal: { reason: 'home-missing' } }, live()]);
    await r.host.start(START);
    r.trace.length = 0;
    await r.host.retryLaunch('s1');
    expect(r.trace).toEqual([
      'notify:term.resize',
      'call:sessions.retryLaunch',
      `attach:${APP_ATTACH_HISTORY_LINES}`,
      'data:SCREEN:replay',
    ]);
  });

  it('retryLaunch with no pane only asks the server', async () => {
    const r = rig([live()]);
    await r.host.retryLaunch('s1');
    expect(r.trace).toEqual(['call:sessions.retryLaunch']);
  });

  it('cold start holds term.show until the prelude is written, then attaches', async () => {
    const r = rig([live({ spawned: true, prelude: paint('HISTORY') })], { firstPaint: '' });
    const started = r.host.start(START);
    // The server's banner bytes arrive as term.show before the start reply.
    r.host.show('s1', 'BANNER');
    await started;
    expect(r.trace.filter((t) => !t.startsWith('notify'))).toEqual([
      'call:sessions.start',
      'data:HISTORY:replay',
      'data:BANNER',
      `attach:${APP_ATTACH_HISTORY_LINES}`,
    ]);
  });

  it("a refused start writes its can't-start line after the replayed history", async () => {
    const r = rig([{ ok: false, refusal: { reason: 'home-missing' }, prelude: paint('OLD') }]);
    const started = r.host.start(START);
    r.host.show('s1', 'CANT');
    await started;
    expect(r.sent.at(-1)).toEqual({
      type: 'term:attach-complete',
      sessionId: 's1',
      attached: false,
    });
    r.host.show('s1', 'LATER');
    expect(r.trace.filter((t) => !t.startsWith('notify'))).toEqual([
      'call:sessions.start',
      'data:OLD:replay',
      'data:CANT',
      'data:LATER',
    ]);
  });

  it('a failed sessions.start still releases the held term.show bytes', async () => {
    const r = rig([]);
    const started = r.host.start(START);
    r.host.show('s1', 'CANT');
    await started;
    expect(r.trace.filter((t) => !t.startsWith('notify'))).toEqual([
      'call:sessions.start',
      'data:CANT',
    ]);
  });

  it('settles presentation after a silent attach or a link failure without writing bytes', async () => {
    const silent = rig([live()], { firstPaint: '' });
    await silent.host.start(START);
    expect(silent.sent).toEqual([
      { type: 'term:attach-complete', sessionId: 's1', attached: true },
    ]);
    const failed = rig([live()], {
      attachWaitsFor: async () => {
        throw new Error('no observer link');
      },
    });
    await failed.host.start(START);
    expect(failed.sent).toEqual([
      { type: 'term:attach-complete', sessionId: 's1', attached: false },
    ]);
  });

  it('finished writes prelude, emits term:exit, attaches nothing', async () => {
    const r = rig([
      {
        ok: true,
        finished: { exitCode: 7, reason: 'exited', output: 'bye' },
        prelude: paint('bye'),
      },
    ]);
    await r.host.start(START);
    expect(r.trace.filter((t) => !t.startsWith('notify'))).toEqual([
      'call:sessions.start',
      'data:bye:replay',
      'exit:7',
    ]);
    expect(r.attaches).toHaveLength(0);
  });

  it('finished cold start stays ended across server reconnect', async () => {
    const r = rig([
      {
        ok: true,
        finished: { exitCode: 7, reason: 'exited', output: 'bye' },
        prelude: paint('bye'),
      },
    ]);
    await r.host.start(START);
    r.setConnected(false);
    r.setConnected(true);
    r.host.serverConnected();
    await flush();
    expect(r.trace.filter((entry) => entry === 'call:sessions.start')).toHaveLength(1);
  });

  it('refusal writes prelude only', async () => {
    const r = rig([{ ok: false, refusal: { reason: 'home-missing' }, prelude: paint('OLD') }]);
    await r.host.start(START);
    expect(r.trace.filter((t) => !t.startsWith('notify'))).toEqual([
      'call:sessions.start',
      'data:OLD:replay',
    ]);
    expect(r.attaches).toHaveLength(0);
  });

  it('link CLOSE does not change state', async () => {
    const r = rig([live()]);
    await r.host.start(START);
    r.trace.length = 0;
    r.attaches[0].events.closed('exited', 3, false);
    await flush();
    // A later list that still says running/live (status lags the CLOSE) re-attaches nothing.
    const prev = r.setViews([view({ busy: true })]);
    r.host.sessionsChanged(prev, [view({ busy: true })]);
    await flush();
    expect(r.trace).toEqual([]);
    expect(r.sent.filter((m) => m.type === 'term:exit')).toHaveLength(0);
  });

  it('running→exited emits term:exit with cached code', async () => {
    const r = rig([live()]);
    await r.host.start(START);
    const exited = view({ status: 'exited', exitCode: 2 });
    const prev = r.setViews([exited]);
    r.host.sessionsChanged(prev, [exited]);
    expect(r.trace.at(-1)).toBe('exit:2');
    // Only on the transition.
    r.host.sessionsChanged([exited], [exited]);
    expect(r.sent.filter((m) => m.type === 'term:exit')).toHaveLength(1);
  });

  it('running→exited with no code emits the process exited line', async () => {
    const r = rig([live()]);
    await r.host.start(START);
    const exited = view({ status: 'exited', exitCode: null });
    const prev = r.setViews([exited]);
    r.host.sessionsChanged(prev, [exited]);
    expect(r.sent).toContainEqual({
      type: 'term:data',
      sessionId: 's1',
      data: '\r\n\x1b[2m[process exited]\x1b[0m\r\n',
    });
    expect(r.sent.filter((m) => m.type === 'term:exit')).toHaveLength(0);
  });

  it('input dropped while client null', async () => {
    const r = rig([live()]);
    await r.host.start(START);
    r.setConnected(false);
    r.trace.length = 0;
    r.host.input('s1', 'x');
    expect(r.trace).toEqual([]);
    r.setConnected(true);
    r.host.input('s1', 'y');
    expect(r.trace).toEqual([
      'notify:term.input',
      JSON.stringify({ sessionId: 's1', generation: 1, data: 'y' }),
    ]);
  });

  it('input typed under the replayed history, before the attach completes, reaches the server', async () => {
    let finishAttach = () => {};
    const attachWaitsFor = new Promise<void>((resolve) => {
      finishAttach = resolve;
    });
    const r = rig([live({ generation: 4, spawned: true, prelude: paint('HISTORY') })], {
      attachWaitsFor: () => attachWaitsFor,
    });
    // The store learns the generation from sessions.changed, which can arrive after the reply.
    r.setViews([
      view({ runtime: { generation: null, spawn: 'none', reportedStatus: null, lastSize: null } }),
    ]);
    const started = r.host.start(START);
    await flush();
    expect(r.trace).toContain('data:HISTORY:replay');
    expect(r.trace).not.toContain('data:SCREEN:replay');
    r.trace.length = 0;
    r.host.input('s1', 'x');
    expect(r.trace).toEqual([
      'notify:term.input',
      JSON.stringify({ sessionId: 's1', generation: 4, data: 'x' }),
    ]);
    finishAttach();
    await started;
  });

  it('input with no generation is dropped', () => {
    const r = rig([]);
    r.setViews([
      view({ runtime: { generation: null, spawn: 'none', reportedStatus: null, lastSize: null } }),
    ]);
    r.host.input('s1', 'x');
    expect(r.trace).toEqual([]);
  });

  it('relaunched live session with mounted pane re-attaches', async () => {
    const stale = view({
      status: 'stale',
      runtime: { generation: null, spawn: 'none', reportedStatus: null, lastSize: null },
    });
    const r = rig([{ ok: false, refusal: { reason: 'home-missing' } }, live({ generation: 2 })]);
    r.setViews([stale]);
    await r.host.start(START);
    expect(r.attaches).toHaveLength(0);
    const relaunched = view({
      runtime: { generation: 2, spawn: 'live', reportedStatus: null, lastSize: null },
    });
    const prev = r.setViews([relaunched]);
    r.host.sessionsChanged(prev, [relaunched]);
    await flush();
    expect(r.trace.filter((t) => t.startsWith('call') || t.startsWith('attach'))).toEqual([
      'call:sessions.start',
      'call:sessions.start',
      `attach:${APP_ATTACH_HISTORY_LINES}`,
    ]);
  });

  it('restartSeq bump closes the link and attaches nothing until the remount', async () => {
    const r = rig([live()]);
    await r.host.start(START);
    const bumped = view({ restartSeq: 1 });
    const prev = r.setViews([bumped]);
    r.host.sessionsChanged(prev, [bumped]);
    await flush();
    expect(r.attaches[0].closed).toBe(true);
    expect(r.attaches).toHaveLength(1);
  });

  it('hc reconnect re-attaches with history 0', async () => {
    const r = rig([live()]);
    await r.host.start(START);
    r.attaches[0].events.closed('disconnected', null, true);
    await flush();
    r.host.hcReconnected();
    await flush();
    expect(r.attaches.map((a) => a.history)).toEqual([APP_ATTACH_HISTORY_LINES, 0]);
  });

  it('hc reconnect does not reattach a generation that already ended', async () => {
    const r = rig([live()]);
    await r.host.start(START);
    r.attaches[0].events.closed('exited', null, false);
    await flush();
    r.host.hcReconnected();
    await flush();
    expect(r.attaches).toHaveLength(1);
  });

  const announceSize = (host: ReturnType<typeof createTerminalHost>, owner: 'you' | 'other') => {
    const event = {
      sessionId: START.sessionId,
      size: { cols: 120, rows: 40 },
      owner: { owner, name: owner === 'other' ? 'Mac' : null },
    };
    host.sized(event);
    return event;
  };

  it('the old link ending while the next generation attaches does not end that generation', async () => {
    let gate: Promise<void> | undefined;
    let finishAttach = () => {};
    const on = (generation: number) =>
      view({ runtime: { generation, spawn: 'live', reportedStatus: null, lastSize: null } });
    const r = rig([live({ generation: 3 }), live({ generation: 4 })], {
      attachWaitsFor: () => gate,
    });
    r.setViews([on(3)]);
    await r.host.start(START);
    gate = new Promise<void>((resolve) => {
      finishAttach = resolve;
    });
    const prev = r.setViews([on(4)]);
    r.host.sessionsChanged(prev, [on(4)]);
    await flush();
    expect(r.attaches).toHaveLength(2);
    r.attaches[0].events.closed('exited', 0, false);
    finishAttach();
    await flush();
    r.attaches[1].events.closed('disconnected', null, true);
    r.host.hcReconnected();
    await flush();
    expect(r.attaches).toHaveLength(3);
  });

  it('tells the window when the session takes another size', async () => {
    const r = rig([live()]);
    await r.host.start(START);
    const event = announceSize(r.host, 'other');
    expect(r.sent).toContainEqual({ type: 'term:size', ...event });
  });

  it.each(['other', 'you'] as const)(
    're-sends size on reconnect only as owner (%s)',
    async (owner) => {
      const r = rig([live()]);
      await r.host.start(START);
      r.host.facts(START.sessionId, { fg: '#fff', bg: '#000' });
      announceSize(r.host, owner);
      r.trace.length = 0;
      r.host.serverConnected();
      expect(r.trace).toEqual(
        owner === 'you' ? ['notify:term.resize', 'notify:term.facts'] : ['notify:term.facts'],
      );
    },
  );

  it('server reconnect does not restart a generation that already ended', async () => {
    const r = rig([live()]);
    await r.host.start(START);
    r.attaches[0].events.closed('exited', null, false);
    await flush();
    r.setConnected(false);
    r.setConnected(true);
    r.host.serverConnected();
    await flush();
    expect(r.trace.filter((entry) => entry === 'call:sessions.start')).toHaveLength(1);
    expect(r.attaches).toHaveLength(1);
  });

  it('a start while down runs on serverConnected', async () => {
    const r = rig([live()], { connected: false });
    await r.host.start(START);
    expect(r.trace).toEqual([]);
    r.setConnected(true);
    r.host.serverConnected();
    await flush();
    expect(r.attaches).toHaveLength(1);
  });

  describe("mode 'view'", () => {
    const VIEW = { ...START, mode: 'view' } as const;
    const exited = view({
      status: 'exited',
      exitCode: 7,
      runtime: { generation: 1, spawn: 'none', reportedStatus: null, lastSize: null },
    });
    const viewed = (exitCode: number | null, data = 'OLD'): StartResult => ({
      ok: true,
      viewed: { exitCode },
      prelude: data ? paint(data) : { data: '', replay: [] },
    });

    it("a run start's params carry no mode, as an older app's did", async () => {
      const r = rig([live()]);
      await r.host.start(START);
      expect(r.params).toEqual([{ sessionId: 's1' }]);
    });

    it('asks for a view, writes the stored output, then the exit line, and attaches nothing', async () => {
      const r = rig([viewed(7)]);
      r.setViews([exited]);
      await r.host.start(VIEW);
      expect(r.params).toEqual([{ sessionId: 's1', mode: 'view' }]);
      expect(r.trace.filter((t) => !t.startsWith('notify'))).toEqual([
        'call:sessions.start',
        'data:OLD:replay',
        'exit:7',
      ]);
      expect(r.attaches).toHaveLength(0);
    });

    it('with no stored output and no code: only the process exited line', async () => {
      const r = rig([viewed(null, '')]);
      r.setViews([exited]);
      await r.host.start(VIEW);
      expect(r.sent).toEqual([
        { type: 'term:data', sessionId: 's1', data: '\r\n\x1b[2m[process exited]\x1b[0m\r\n' },
        { type: 'term:attach-complete', sessionId: 's1', attached: false },
      ]);
    });

    it('a server reconnect does not paint the view again, with or without a generation', async () => {
      for (const generation of [1, null]) {
        const r = rig([viewed(7)]);
        r.setViews([{ ...exited, runtime: { ...exited.runtime, generation } }]);
        await r.host.start(VIEW);
        r.host.serverConnected();
        r.host.hcReconnected();
        await flush();
        expect(r.trace.filter((t) => t === 'call:sessions.start')).toHaveLength(1);
        expect(r.sent.filter((m) => m.type === 'term:exit')).toHaveLength(1);
      }
    });

    it('a view of a session the server has live attaches', async () => {
      const r = rig([live()]);
      await r.host.start(VIEW);
      expect(r.params).toEqual([{ sessionId: 's1', mode: 'view' }]);
      expect(r.attaches).toHaveLength(1);
    });

    it('a view that attached to a live program starts like any other with the next server', async () => {
      const r = rig([live(), live()]);
      await r.host.start(VIEW);
      r.attaches[0].events.closed('disconnected', null, true);
      r.host.serverConnected();
      await flush();
      expect(r.params).toEqual([{ sessionId: 's1', mode: 'view' }, { sessionId: 's1' }]);
    });

    it('a view pane mounted while down asks for a view on serverConnected', async () => {
      const r = rig([viewed(7)], { connected: false });
      r.setViews([exited]);
      await r.host.start(VIEW);
      r.setConnected(true);
      r.host.serverConnected();
      await flush();
      expect(r.params).toEqual([{ sessionId: 's1', mode: 'view' }]);
      expect(r.attaches).toHaveLength(0);
    });
  });
});

it('reopening shows only the time left and never revives an expired question', async () => {
  const r = rig([live()]);
  const now = vi.spyOn(Date, 'now');
  try {
    now.mockReturnValue(1000);
    const event = { t: 'asked', person: 'guest', until: 31000 } as const;
    r.host.controlled({ sessionId: 's1', event });
    r.sent.length = 0;
    now.mockReturnValue(29000);
    await r.host.start(START);
    expect(controlSent(r)).toEqual([event]);
    r.sent.length = 0;
    now.mockReturnValue(31000);
    await r.host.start(START);
    expect(controlSent(r)).toEqual([]);
  } finally {
    now.mockRestore();
  }
});
