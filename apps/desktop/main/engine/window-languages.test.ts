import type { LspCallType, LspMessage, LspResult } from '@conduit/workspace/lsp-protocol';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { expect, it, vi } from 'vitest';
import { ServerCallError } from './server-client';
import { createWindowLanguages } from './window-languages';

type Answer = LspResult<LspCallType>;
const down = () => new ServerCallError('disconnected', 'away');
const file = (path: string, text = 'one', version = 1): LspMessage => ({
  type: 'lsp:open',
  path,
  languageId: 'go',
  version,
  text,
});
const status = (state: 'ready' | 'stopped', pid: number | null) => ({
  serverKey: 'go:/p',
  languageId: 'go',
  root: '/p',
  state,
  busy: false,
  pid,
});

/** An engine that can go away and come back. */
function setup() {
  let sent: LspMessage[] = [];
  let up = false;
  let minimized = false;
  let drop = () => {};
  const delivered: HostToWebview[] = [];
  const failed = vi.fn();
  const answers = new Map<LspCallType, () => Promise<Answer> | Answer>();
  const plain = (m: LspMessage): Answer =>
    m.type === 'lsp:open' ? { serverKey: `go:${m.path}`, state: 'ready' } : { ok: true };
  const languages = createWindowLanguages({
    ready: async () => {
      if (!up) throw down();
    },
    minimized: () => minimized,
    deliver: (m) => delivered.push(m),
    failed,
  });
  const connect = () => {
    up = true;
    sent = [];
    const ended = new Promise<never>((_, reject) => {
      drop = () => reject(down());
    });
    ended.catch(() => {});
    languages.connected((m) => {
      sent.push(m);
      const answer = answers.get(m.type) ?? (() => plain(m));
      return Promise.race([ended, Promise.resolve().then(answer)]);
    });
  };
  const disconnect = () => {
    up = false;
    drop();
    languages.disconnected();
  };
  return {
    languages,
    delivered,
    failed,
    answers,
    connect,
    disconnect,
    sent: () => sent,
    minimize(value: boolean) {
      minimized = value;
      languages.minimized();
    },
    ask: (msg: LspMessage, epoch = 'page') => languages.handle({ epoch, msg }),
  };
}
const settled = async (work: Promise<unknown>) => {
  let done = false;
  void work.then(() => {
    done = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  return done;
};

it('opens a window its documents again after the engine restarted, with their latest text', async () => {
  const s = setup();
  s.connect();
  await s.ask(file('/p/a.go'));
  await s.ask(file('/p/b.go'));
  await s.ask(file('/p/closed.go'));
  await s.ask({ type: 'lsp:change', path: '/p/a.go', version: 2, text: 'two' });
  await s.ask({ type: 'lsp:close', path: '/p/closed.go' });
  await s.ask({ type: 'lsp:visible', paths: ['/p/a.go'] });
  s.disconnect();
  await s.ask({ type: 'lsp:change', path: '/p/b.go', version: 5, text: 'five' });
  s.connect();
  expect(s.sent()).toEqual([
    file('/p/a.go', 'two', 2),
    file('/p/b.go', 'five', 5),
    { type: 'lsp:visible', paths: ['/p/a.go'] },
    { type: 'lsp:trustState' },
  ]);
  expect(s.failed).not.toHaveBeenCalled();
});

it('answers an open that waits for the engine once it is there, and sends it once', async () => {
  const s = setup();
  const early = s.ask(file('/p/a.go'));
  expect(await settled(early)).toBe(false);
  s.connect();
  expect(await early).toEqual({ serverKey: 'go:/p/a.go', state: 'ready' });
  expect(s.sent()).toEqual([file('/p/a.go')]);
  s.answers.set('lsp:open', () => new Promise(() => {}));
  const cut = s.ask(file('/p/b.go'));
  s.disconnect();
  s.answers.clear();
  s.connect();
  expect(await cut).toEqual({ serverKey: 'go:/p/b.go', state: 'ready' });
});

it('waits for the languages and trusted folders, which the page asks for only once', async () => {
  const s = setup();
  const known = { servers: [], languages: [{ languageId: 'go' }] } as unknown as Answer;
  s.answers.set('lsp:statusSnapshot', () => known);
  s.answers.set('lsp:trustState', () => ({ trusted: ['/p'], prompt: null }));
  const languages = s.ask({ type: 'lsp:statusSnapshot' });
  const trust = s.ask({ type: 'lsp:trustState' });
  expect(await settled(Promise.race([languages, trust]))).toBe(false);
  s.connect();
  expect(await languages).toEqual(known);
  expect(await trust).toEqual({ trusted: ['/p'], prompt: null });
});

it('says after a restart which servers stopped, and what is trusted now', async () => {
  const s = setup();
  s.connect();
  s.answers.set('lsp:trustState', () => ({ trusted: ['/p'], prompt: null }));
  await s.ask({ type: 'lsp:visible', paths: [] });
  s.languages.delivered({ type: 'lsp:status', root: '/p', status: status('ready', 7) });
  s.disconnect();
  expect(s.delivered).toEqual([
    { type: 'lsp:status', root: '/p', status: { ...status('stopped', null), progress: undefined } },
  ]);
  s.connect();
  await vi.waitFor(() =>
    expect(s.delivered[1]).toEqual({ type: 'lsp:trust', trusted: ['/p'], prompt: null }),
  );
  s.languages.delivered({ type: 'lsp:status', root: '/p', status: status('ready', 8) });
  s.languages.delivered({ type: 'lsp:status', root: '/p', status: status('stopped', null) });
  s.disconnect();
  expect(s.delivered).toHaveLength(2);
});

it('also stops the servers that a window learned of from the list', async () => {
  const s = setup();
  s.connect();
  s.answers.set('lsp:statusSnapshot', () => ({ servers: [status('ready', 7)], languages: [] }));
  await s.ask({ type: 'lsp:statusSnapshot' });
  s.disconnect();
  expect(s.delivered).toHaveLength(1);
});

it('closes in the engine what a reloaded page had open, and refuses its late messages', async () => {
  const s = setup();
  s.connect();
  await s.ask(file('/p/a.go'), 'old');
  await s.ask({ type: 'lsp:visible', paths: ['/p/a.go'] }, 'old');
  s.answers.set('lsp:request', () => new Promise(() => {}));
  const at = { path: '/p/a.go', version: 1, op: 'hover', line: 1, character: 1 } as const;
  void s.ask({ type: 'lsp:request', requestId: 'r1', ...at }, 'old');
  await vi.waitFor(() => expect(s.sent()).toHaveLength(3));
  await s.ask(file('/p/a.go', 'new'), 'new');
  expect(s.sent().slice(3)).toEqual([
    { type: 'lsp:cancel', requestId: 'r1' },
    { type: 'lsp:close', path: '/p/a.go' },
    { type: 'lsp:visible', paths: [] },
    file('/p/a.go', 'new'),
  ]);
  const late = { type: 'lsp:change', path: '/p/a.go', version: 9, text: 'late' } as const;
  expect(await s.ask(late, 'old')).toEqual({ ok: false });
  expect(s.sent()).toHaveLength(7);
  s.disconnect();
  s.connect();
  expect(s.sent()[0]).toEqual(file('/p/a.go', 'new'));
});

it('shows the engine no files of a minimized window, and the latest once it is back', async () => {
  const s = setup();
  s.minimize(true);
  s.connect();
  expect(s.sent()).toEqual([]);
  const seen = () => s.sent().flatMap((m) => (m.type === 'lsp:visible' ? [m.paths] : []));
  await s.ask({ type: 'lsp:visible', paths: ['/p/a.go'] });
  s.minimize(false);
  s.minimize(true);
  await vi.waitFor(() => expect(seen()).toEqual([[], ['/p/a.go'], []]));
  s.disconnect();
  s.minimize(false);
  s.connect();
  expect(seen()).toEqual([['/p/a.go']]);
});

it('says at once that a question has no answer while the engine is away', async () => {
  const s = setup();
  const at = { path: '/p/a.go', version: 1, op: 'hover', line: 1, character: 1 } as const;
  expect(await s.ask({ type: 'lsp:request', requestId: 'r1', ...at })).toEqual({
    kind: 'unavailable',
    reason: 'server-error',
  });
  expect(await s.ask({ type: 'lsp:trustRevoke', path: '/p' })).toEqual({ ok: false });
  expect(s.failed).not.toHaveBeenCalled();
});

it('reports a fault and still answers, so that the page has nothing to catch', async () => {
  const s = setup();
  s.connect();
  const fault = new ServerCallError('invalid', 'no');
  for (const type of ['lsp:open', 'lsp:trustState', 'lsp:restart'] as const)
    s.answers.set(type, () => Promise.reject(fault));
  expect(await s.ask(file('/p/a.go'))).toEqual({ serverKey: null, state: 'no-root' });
  expect(await s.ask({ type: 'lsp:trustState' })).toEqual({ trusted: [], prompt: null });
  expect(await s.ask({ type: 'lsp:restart', languageId: 'go' })).toEqual({
    ok: false,
  });
  expect(s.failed.mock.calls).toEqual([[fault], [fault], [fault]]);
});

it('lets everyone who waits go when the window closes', async () => {
  const s = setup();
  const waiting = [s.ask(file('/p/a.go')), s.ask({ type: 'lsp:trustState' })];
  await settled(waiting[0]);
  s.languages.close();
  expect(await Promise.all(waiting)).toEqual([
    { serverKey: null, state: 'no-root' },
    { trusted: [], prompt: null },
  ]);
  s.connect();
  expect(s.sent()).toEqual([]);
});

it('opens nothing twice when the engine is asked about the window again', async () => {
  const s = setup();
  s.connect();
  await s.ask(file('/p/a.go'));
  const again = vi.fn(async (): Promise<Answer> => ({ ok: true }));
  s.languages.connected(again);
  expect(again).not.toHaveBeenCalled();
});
