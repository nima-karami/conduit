import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostToWebview } from '../../workspace/protocol';
import * as store from './mcp-ask-store';

const bridge = vi.hoisted(() => ({
  listeners: [] as ((m: HostToWebview) => void)[],
  post: vi.fn(),
}));
vi.mock('../bridge', () => ({
  subscribe: (cb: (m: HostToWebview) => void) => {
    bridge.listeners.push(cb);
    return () => {};
  },
  post: bridge.post,
}));
const toast = vi.hoisted(() => ({ pushToast: vi.fn() }));
vi.mock('../overlays/toast-store', () => toast);

function emit(m: HostToWebview): void {
  for (const l of bridge.listeners) l(m);
}

function ask(askId: string, handle = 'fake-1'): HostToWebview {
  return {
    type: 'mcp:ask',
    askId,
    callerSessionId: `s-${askId}`,
    callerHandle: handle,
    tool: 'open_session',
    summary: { tool: 'open_session', path: '/w', agent: 'claude', focus: true },
    args: { path: '/w' },
    source: 'global',
    grantable: true,
  };
}

// The store is a module singleton subscribed once at import; each case starts from it emptied.
beforeEach(() => {
  for (const a of store.getAsksSnapshot()) store.answerAsk(a.askId, 'deny');
  bridge.post.mockReset();
  toast.pushToast.mockReset();
});

describe('mcp-ask-store', () => {
  it('mcp:ask appends oldest first', () => {
    emit(ask('a1'));
    emit(ask('a2'));
    expect(store.getAsksSnapshot().map((a) => a.askId)).toEqual(['a1', 'a2']);
    expect(store.getAsksSnapshot()[0]).toEqual({
      askId: 'a1',
      callerSessionId: 's-a1',
      callerHandle: 'fake-1',
      tool: 'open_session',
      summary: { tool: 'open_session', path: '/w', agent: 'claude', focus: true },
      args: { path: '/w' },
      source: 'global',
      grantable: true,
    });
  });

  it('upserts a repeated mcp:ask by askId without duplicating its card', () => {
    emit(ask('a1'));
    emit(ask('a1'));
    expect(store.getAsksSnapshot().map((a) => a.askId)).toEqual(['a1']);
  });

  it('an authoritative snapshot clears an ask whose askClosed event was lost', () => {
    emit(ask('a1'));
    emit(ask('a2'));
    const snapshot: HostToWebview = {
      type: 'mcp:asksSnapshot',
      asks: [ask('a2') as Extract<HostToWebview, { type: 'mcp:ask' }>],
    };
    emit(snapshot);
    emit(snapshot);
    expect(store.getAsksSnapshot().map((a) => a.askId)).toEqual(['a2']);
  });

  it('notifies subscribers on change and stops after unsubscribe', () => {
    const cb = vi.fn();
    const off = store.subscribeAsks(cb);
    emit(ask('a1'));
    expect(cb).toHaveBeenCalledTimes(1);
    off();
    emit(ask('a2'));
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('answerAsk posts mcp:askAnswer and removes it', () => {
    emit(ask('a1'));
    emit(ask('a2'));
    store.answerAsk('a1', 'approve');
    expect(bridge.post).toHaveBeenCalledWith({
      type: 'mcp:askAnswer',
      askId: 'a1',
      answer: 'approve',
    });
    expect(store.getAsksSnapshot().map((a) => a.askId)).toEqual(['a2']);
    expect(toast.pushToast).not.toHaveBeenCalled();
  });

  it('askClosed expired removes and toasts "Request from fake-1 expired"', () => {
    emit(ask('a1'));
    emit({ type: 'mcp:askClosed', callerSessionId: 's1', askId: 'a1', outcome: 'expired' });
    expect(store.getAsksSnapshot()).toEqual([]);
    expect(toast.pushToast).toHaveBeenCalledWith({
      message: 'Request from fake-1 expired',
      variant: 'info',
    });
  });

  it('answered removes the card and toasts nothing', () => {
    emit(ask('a1'));
    emit(ask('a2'));
    emit({ type: 'mcp:askClosed', callerSessionId: 's1', askId: 'a1', outcome: 'answered' });
    expect(store.getAsksSnapshot().map((a) => a.askId)).toEqual(['a2']);
    expect(toast.pushToast).not.toHaveBeenCalled();
  });

  it('cancelled toasts the cancelled copy', () => {
    emit(ask('a1', 'codex-2'));
    emit({ type: 'mcp:askClosed', callerSessionId: 's1', askId: 'a1', outcome: 'cancelled' });
    expect(store.getAsksSnapshot()).toEqual([]);
    expect(toast.pushToast).toHaveBeenCalledWith({
      message: 'Request from codex-2 was cancelled',
      variant: 'info',
    });
  });

  it('an answer that raced the expiry still toasts the expiry (review r1-S2 C8)', () => {
    emit(ask('a1', 'codex-2'));
    store.answerAsk('a1', 'approve');
    emit({ type: 'mcp:askClosed', callerSessionId: 's1', askId: 'a1', outcome: 'expired' });
    expect(toast.pushToast).toHaveBeenCalledTimes(1);
    expect(toast.pushToast).toHaveBeenCalledWith({
      message: 'Request from codex-2 expired',
      variant: 'info',
    });
    emit({ type: 'mcp:askClosed', callerSessionId: 's1', askId: 'a1', outcome: 'expired' });
    expect(toast.pushToast).toHaveBeenCalledTimes(1);
  });

  it('askClosed for an unknown id is ignored', () => {
    emit(ask('a1'));
    const before = store.getAsksSnapshot();
    emit({ type: 'mcp:askClosed', callerSessionId: 's1', askId: 'nope', outcome: 'expired' });
    expect(store.getAsksSnapshot()).toBe(before);
    expect(toast.pushToast).not.toHaveBeenCalled();
  });

  it('requestAskFocus notifies focus subscribers', () => {
    const cb = vi.fn();
    const off = store.subscribeAskFocus(cb);
    store.requestAskFocus();
    expect(cb).toHaveBeenCalledTimes(1);
    off();
    store.requestAskFocus();
    expect(cb).toHaveBeenCalledTimes(1);
  });
});
