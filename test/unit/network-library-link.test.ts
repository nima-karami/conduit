import { describe, expect, it, vi } from 'vitest';
import { createLibraryLink, type LibraryLinkDeps } from '../../server/network/library-link';
import type { LibraryServer } from '../../src/contracts/library';
import { LIBRARY_LIMITS } from '../../src/contracts/library';
import { LIBRARY_MIN_MINOR, LINK_FRAME_MAX_BYTES } from '../../src/contracts/link-protocol';

const caller = { sessionId: 'session-1', handle: 'codex-1' };
const args = { path: 'Writing/notes/intro.md' };
const call = { t: 'library.call', id: 'call-1', op: 'read', ...caller, args } as const;
const value = { text: 'hello', path: args.path, totalLines: 1 };
const result = { t: 'library.result', id: call.id, ok: true, result: value } as const;

function setup(overrides: Partial<LibraryLinkDeps> = {}) {
  const library = {
    read: vi.fn<LibraryServer['read']>(async () => ({ ok: true, value })),
    browse: vi.fn<LibraryServer['browse']>(async () => ({ ok: true, value: { entries: [] } })),
    search: vi.fn<LibraryServer['search']>(async () => ({
      ok: true,
      value: { hits: [], partial: false },
    })),
    assign: vi.fn<LibraryServer['assign']>(() => ({ ok: true, value: { collections: [] } })),
    indexText: vi.fn<LibraryServer['indexText']>(() => 'Shared skills'),
    sessionGone: vi.fn(),
    ui: vi.fn(),
    save: vi.fn(),
    checkSource: vi.fn(),
    preview: vi.fn(),
    onChange: vi.fn(),
    stop: vi.fn(),
  } satisfies LibraryServer;
  const deps = {
    send: vi.fn<LibraryLinkDeps['send']>(() => true),
    controllers: () => ['controller', 'other'],
    isDialedSsh: (machine: string) => machine === 'remote',
    peerMinor: () => LIBRARY_MIN_MINOR,
    linkState: () => 'up',
    sessionsOf: () => [caller.sessionId],
    library: () => library,
    newId: () => call.id,
    now: () => 0,
    setTimer: vi.fn<LibraryLinkDeps['setTimer']>(() => vi.fn()),
    ...overrides,
  } satisfies LibraryLinkDeps;
  return { link: createLibraryLink(deps), deps, library };
}

describe('forwarding to an SSH controller', () => {
  it('sends to the first controller and accepts only that controller’s result', async () => {
    const { link, deps } = setup();
    const pending = link.forward(caller, 'read', args, new AbortController().signal);
    expect(link.controller()).toBe('controller');
    expect(deps.send).toHaveBeenCalledExactlyOnceWith('controller', call);
    link.onResult('other', { ...result, result: { text: 'wrong' } });
    link.linkChanged('controller', true);
    link.onResult('controller', result);
    await expect(pending).resolves.toEqual({ ok: true, value });
  });

  it.each<[string, Partial<LibraryLinkDeps>, string]>([
    ['no controller', { controllers: () => [] }, 'unreachable'],
    ['missing link', { linkState: () => null }, 'unreachable'],
    ['old version', { peerMinor: () => LIBRARY_MIN_MINOR - 1 }, 'not_supported'],
  ])('returns immediately for %s', async (_label, overrides, code) => {
    const { link, deps } = setup(overrides);
    await expect(
      link.forward(caller, 'read', args, new AbortController().signal),
    ).resolves.toMatchObject({ ok: false, error: { code } });
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.setTimer).not.toHaveBeenCalled();
  });

  it('keeps the recorded controller selected when its link goes down', async () => {
    const { link, deps } = setup({ linkState: () => 'down' });
    link.linkChanged('controller', false);
    expect(link.controller()).toBe('controller');
    await expect(
      link.forward(caller, 'read', args, new AbortController().signal),
    ).resolves.toMatchObject({ ok: false, error: { code: 'unreachable' } });
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.setTimer).not.toHaveBeenCalled();
  });

  it('accepts an answer after the send reports backpressure', async () => {
    const { link } = setup({ send: () => false });
    const pending = link.forward(caller, 'read', args, new AbortController().signal);
    link.onResult('controller', result);
    await expect(pending).resolves.toEqual({ ok: true, value });
  });

  it('waits up to the call budget on a degraded link', async () => {
    const cancel = vi.fn();
    const setTimer = vi.fn<LibraryLinkDeps['setTimer']>(() => cancel);
    const { link } = setup({ linkState: () => 'degraded', setTimer });
    const pending = link.forward(caller, 'read', args, new AbortController().signal);
    expect(setTimer).toHaveBeenCalledExactlyOnceWith(expect.any(Function), LIBRARY_LIMITS.callMs);
    setTimer.mock.calls[0][0]();
    await expect(pending).resolves.toMatchObject({ ok: false, error: { code: 'timed_out' } });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each(['abort', 'drop', 'stop', 'send refusal'] as const)(
    'settles as unreachable on %s and clears the timer',
    async (cause) => {
      const cancel = vi.fn();
      const { link } = setup({
        setTimer: () => cancel,
        send: () => (cause === 'send refusal' ? null : true),
      });
      const abort = new AbortController();
      const pending = link.forward(caller, 'read', args, abort.signal);
      if (cause === 'abort') abort.abort();
      if (cause === 'drop') link.linkChanged('controller', false);
      if (cause === 'stop') link.stop();
      link.onResult('controller', result);
      await expect(pending).resolves.toMatchObject({ ok: false, error: { code: 'unreachable' } });
      expect(cancel).toHaveBeenCalledOnce();
    },
  );
});

describe('serving an SSH remote', () => {
  it('takes the machine identity from the link', async () => {
    const { link, deps, library } = setup();
    const forged = { ...call, machine: 'someone-else' };
    link.serve('remote', forged);
    await vi.waitFor(() => expect(deps.send).toHaveBeenCalledExactlyOnceWith('remote', result));
    expect(library.read).toHaveBeenCalledExactlyOnceWith({ machine: 'remote', ...caller }, args);
  });

  it.each<[string, string, Partial<LibraryLinkDeps>]>([
    ['guest', 'guest', {}],
    ['missing session', 'remote', { sessionsOf: () => ['another-session'] }],
    ['missing snapshot', 'remote', { sessionsOf: () => null }],
    ['missing service', 'remote', { library: () => null }],
  ])('refuses %s without reading', async (_label, machine, overrides) => {
    const { link, deps, library } = setup(overrides);
    link.serve(machine, call);
    await vi.waitFor(() =>
      expect(deps.send).toHaveBeenCalledExactlyOnceWith(
        machine,
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: 'not_found' }),
        }),
      ),
    );
    expect(library.read).not.toHaveBeenCalled();
  });

  it('caps the serialized result in bytes', async () => {
    const { link, deps, library } = setup();
    library.read.mockResolvedValue({
      ok: true,
      value: { ...value, text: 'é'.repeat(LINK_FRAME_MAX_BYTES / 2) },
    });
    link.serve('remote', call);
    await vi.waitFor(() =>
      expect(deps.send).toHaveBeenCalledExactlyOnceWith(
        'remote',
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: 'too_large' }),
        }),
      ),
    );
  });

  it.each([
    { op: 'browse', args: { unknown: 1 } },
    { op: 'search', args: { query: '' } },
    { op: 'read', args: { limit: 0 } },
    { op: 'assign', args: { child: 'bad\nchild', collections: [] } },
    { op: 'assign', args: { child: 'c'.repeat(65), collections: [] } },
    { op: 'assign', args: { child: 'child', collections: 'Writing' } },
  ] as const)('validates $op arguments before dispatch', async (input) => {
    const { link, deps, library } = setup();
    link.serve('remote', { ...call, ...input });
    await vi.waitFor(() =>
      expect(deps.send).toHaveBeenCalledExactlyOnceWith(
        'remote',
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: 'invalid_args' }),
        }),
      ),
    );
    expect(library[input.op]).not.toHaveBeenCalled();
  });

  it('dispatches assign and index with the authenticated caller', async () => {
    const { link, deps, library } = setup();
    link.serve('remote', {
      ...call,
      op: 'assign',
      args: { child: 'child', collections: ['Writing'] },
    });
    link.serve('remote', { ...call, id: 'index-1', op: 'index', args: {} });
    const principal = { machine: 'remote', ...caller };
    expect(library.assign).toHaveBeenCalledExactlyOnceWith(
      principal,
      { machine: 'remote', sessionId: 'child' },
      ['Writing'],
    );
    expect(library.indexText).toHaveBeenCalledExactlyOnceWith(principal);
    await vi.waitFor(() => {
      expect(deps.send).toHaveBeenCalledWith('remote', { ...result, result: { collections: [] } });
      expect(deps.send).toHaveBeenCalledWith('remote', {
        ...result,
        id: 'index-1',
        result: { text: 'Shared skills' },
      });
    });
  });
});
