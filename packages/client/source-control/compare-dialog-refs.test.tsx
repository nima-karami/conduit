// @vitest-environment jsdom

import '../components/loading-dom.testing';
import { GIT_REFS_REPLY_TIMEOUT_MS } from '@conduit/protocol/git';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { HostToWebview, WebviewToHost } from '../../workspace/protocol';
import { CompareDialog } from './compare-dialog';

const bridge = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  listeners: new Set<(message: HostToWebview) => void>(),
}));

vi.mock('../bridge', () => ({
  post: (message: WebviewToHost) => bridge.posted.push(message),
  subscribe: (listener: (message: HostToWebview) => void) => {
    bridge.listeners.add(listener);
    return () => bridge.listeners.delete(listener);
  },
}));

const warn = vi.hoisted(() => vi.fn());
vi.mock('../log', () => ({ log: { warn } }));

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  bridge.posted.length = 0;
  vi.unstubAllGlobals();
});

function reply(message: HostToWebview) {
  act(() => {
    for (const listener of bridge.listeners) listener(message);
  });
}

function mountDialog() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      <CompareDialog
        sessionId="session"
        repoRoot="/repo"
        onCompare={() => {}}
        onCancel={() => {}}
      />,
    ),
  );
  return () => {
    act(() => root.unmount());
    host.remove();
  };
}

function latestRequestId(type: 'git:refs' | 'git:history') {
  const request = bridge.posted.findLast(
    (message): message is Extract<WebviewToHost, { type: 'git:refs' | 'git:history' }> =>
      message.type === type,
  );
  if (request?.requestId === undefined) throw new Error(`Missing request ID for ${type}`);
  return request.requestId;
}

function refsReply(requestId: number | undefined, error?: string, branches: string[] = []) {
  reply({
    type: 'git:refsResult',
    sessionId: 'session',
    repoRoot: '/repo',
    requestId,
    branches,
    current: null,
    tags: [],
    remotes: [],
    error,
  });
}

function historyReply(requestId: number | undefined, state: 'ok' | 'error' | 'empty' = 'ok') {
  reply({
    type: 'git:historyResult',
    sessionId: 'session',
    repoRoot: '/repo',
    requestId,
    commits: [],
    layout: { rows: [], edges: [], laneCount: 0 },
    hasMore: false,
    state,
  });
}

function retry() {
  const button = document.querySelector<HTMLButtonElement>(
    '.compare-dialog__actions .btn--primary',
  );
  expect(button?.textContent).toBe('Retry');
  expect(document.querySelector('.cmp-combo__input')).toBeNull();
  act(() => button?.click());
}

function typeInBase(value: string) {
  const input = document.querySelector<HTMLInputElement>('.cmp-combo__input');
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    set?.call(input, value);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const options = () =>
  [...document.querySelectorAll('.cmp-combo__row')].map((row) => row.textContent);

function expectLoading() {
  expect(document.querySelector('.compare-dialog__loading')).not.toBeNull();
  expect(document.querySelector('.compare-dialog__status--error')).toBeNull();
}

function expectReady() {
  expect(document.querySelector('.compare-dialog__loading')).toBeNull();
  expect(document.querySelector('.cmp-combo__input')).not.toBeNull();
}

it.each(['timeout', 'failed'])(
  'offers Retry on a ref error (%s) and ignores stale replies',
  (error) => {
    const unmount = mountDialog();
    try {
      const initial = latestRequestId('git:refs');
      refsReply(initial, error);
      retry();

      const retried = latestRequestId('git:refs');
      expect(retried).not.toBe(initial);
      refsReply(initial, error);
      expectLoading();
      refsReply(retried);
      historyReply(latestRequestId('git:history'));
      expectReady();
    } finally {
      unmount();
    }
  },
);

it('keeps the ref fields when only history fails, and Retry asks for history alone', () => {
  const unmount = mountDialog();
  try {
    const initial = latestRequestId('git:history');
    const refsRequest = latestRequestId('git:refs');
    refsReply(refsRequest, undefined, ['main']);
    historyReply(initial, 'error');

    const notice = document.querySelector('.compare-dialog__status--error');
    expect(notice?.textContent).toContain("Couldn't load commits");
    expect(document.querySelectorAll('.cmp-combo__input')).toHaveLength(2);
    typeInBase('main');
    expect(options()).toEqual(['main']);
    typeInBase('abcdef1');
    expect(options()).toEqual(['Use commit abcdef1']);

    const button = notice?.querySelector('button');
    expect(button?.textContent).toBe('Retry');
    // jsdom's click() doesn't move focus, so put it where a press would.
    button?.focus();
    act(() => button?.click());
    expect(latestRequestId('git:refs')).toBe(refsRequest);
    expect(document.activeElement).toBe(document.querySelector('.cmp-combo__input'));
    expect(document.querySelector('.compare-dialog__loading')?.textContent).toBe(
      'Loading commits…',
    );
    historyReply(initial);
    expectLoading();
    historyReply(latestRequestId('git:history'));
    expectReady();
  } finally {
    unmount();
  }
});

it('reports whichever read never answers', () => {
  vi.useFakeTimers();
  const status = () => document.querySelector('.compare-dialog__status--error')?.textContent;
  try {
    const unmountHistory = mountDialog();
    refsReply(latestRequestId('git:refs'));
    act(() => vi.advanceTimersByTime(GIT_REFS_REPLY_TIMEOUT_MS));
    expect(status()).toContain("Couldn't load commits");
    expect(document.querySelector('.cmp-combo__input')).not.toBeNull();
    unmountHistory();

    const unmountRefs = mountDialog();
    historyReply(latestRequestId('git:history'));
    act(() => vi.advanceTimersByTime(GIT_REFS_REPLY_TIMEOUT_MS));
    expect(status()).toContain("Couldn't load branches and tags");
    unmountRefs();
  } finally {
    vi.useRealTimers();
  }
});

it('logs why the refs could not be listed, in fixed words and numbers', () => {
  vi.useFakeTimers();
  try {
    const failed = (error: string) => {
      const unmount = mountDialog();
      act(() => vi.advanceTimersByTime(40));
      refsReply(latestRequestId('git:refs'), error);
      unmount();
      return warn.mock.calls.at(-1);
    };
    const said = 'compare refs could not be listed';
    expect(failed('timeout')).toEqual(['git', said, { reason: 'timeout', ms: 40 }]);
    expect(failed('No access to /home/x/repo')).toEqual(['git', said, { reason: 'other', ms: 40 }]);
    const unmount = mountDialog();
    act(() => vi.advanceTimersByTime(GIT_REFS_REPLY_TIMEOUT_MS));
    expect(warn).toHaveBeenLastCalledWith('git', said, {
      reason: 'no reply',
      ms: GIT_REFS_REPLY_TIMEOUT_MS,
    });
    unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('finishes loading when a new repository has no commits', () => {
  const unmount = mountDialog();
  try {
    refsReply(latestRequestId('git:refs'));
    historyReply(latestRequestId('git:history'), 'empty');
    expectReady();
  } finally {
    unmount();
  }
});

it('ignores history replies from a prior dialog and from untagged consumers', () => {
  const unmountFirst = mountDialog();
  const first = latestRequestId('git:history');
  unmountFirst();

  const unmount = mountDialog();
  try {
    const second = latestRequestId('git:history');
    expect(first).toBeLessThan(0);
    expect(second).toBeLessThan(0);
    refsReply(latestRequestId('git:refs'));
    historyReply(first);
    historyReply(undefined);
    historyReply(1);
    expectLoading();
    historyReply(second);
    expectReady();
  } finally {
    unmount();
  }
});
