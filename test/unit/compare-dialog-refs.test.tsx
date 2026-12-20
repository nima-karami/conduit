// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { HostToWebview, WebviewToHost } from '../../src/protocol';
import { CompareDialog } from '../../webview/components/compare-dialog';

const bridge = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  listeners: new Set<(message: HostToWebview) => void>(),
}));

vi.mock('../../webview/bridge', () => ({
  post: (message: WebviewToHost) => bridge.posted.push(message),
  subscribe: (listener: (message: HostToWebview) => void) => {
    bridge.listeners.add(listener);
    return () => bridge.listeners.delete(listener);
  },
}));

afterEach(() => {
  bridge.posted.length = 0;
  vi.unstubAllGlobals();
});

function reply(message: HostToWebview) {
  act(() => {
    for (const listener of bridge.listeners) listener(message);
  });
}

it.each(['timeout', 'failed'])(
  'offers Retry on a ref error (%s) and ignores stale replies',
  (error) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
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
      const initial = bridge.posted.findLast((message) => message.type === 'git:refs');
      expect(initial).toBeDefined();
      const failure = {
        type: 'git:refsResult',
        sessionId: 'session',
        repoRoot: '/repo',
        ...(initial?.requestId !== undefined && { requestId: initial.requestId }),
        branches: [],
        current: null,
        tags: [],
        remotes: [],
        error,
      } as const satisfies HostToWebview;
      reply(failure);

      const retry = document.querySelector<HTMLButtonElement>(
        '.compare-dialog__status--error button',
      );
      expect(retry?.textContent).toBe('Retry');
      expect(document.querySelector('.cmp-combo__input')).toBeNull();
      act(() => retry?.click());
      const retried = bridge.posted.findLast((message) => message.type === 'git:refs');
      expect(retried?.requestId).not.toBe(initial?.requestId);
      reply(failure);
      expect(document.querySelector('.compare-dialog__loading')).not.toBeNull();
      expect(document.querySelector('.compare-dialog__status--error')).toBeNull();
      reply({
        ...failure,
        requestId: retried?.requestId,
        error: undefined,
      });
      const history = bridge.posted.findLast((message) => message.type === 'git:history');
      reply({
        type: 'git:historyResult',
        sessionId: 'session',
        repoRoot: '/repo',
        requestId: history?.requestId,
        commits: [],
        layout: { rows: [], edges: [], laneCount: 0 },
        hasMore: false,
        state: 'empty',
      });
      expect(document.querySelector('.compare-dialog__loading')).toBeNull();
      expect(document.querySelector('.cmp-combo__input')).not.toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  },
);
