// @vitest-environment jsdom
import { emptyPolicyUi } from '@conduit/workspace/conduit-mcp/ui-types';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTreeStore } from '../prewarm/tree-store';
import { SettingsProvider } from '../settings/settings';
import { RightPane } from './right-pane';
import {
  type WorkbenchChromeContextValue,
  WorkbenchChromeProvider,
} from './workbench-chrome-state';

const noop = () => {};
const changesChrome: WorkbenchChromeContextValue = {
  rightOpen: true,
  rightTab: 'changes',
  togglePanel: noop,
  openPanel: noop,
  status: {
    machine: 'This computer',
    branch: null,
    worktree: null,
    liveCount: 0,
    attentionCount: 0,
    firstAttention: null,
    showCommandHint: false,
    waitingUntil: null,
  },
  commandHint: '',
  focusAttention: noop,
  update: { status: null, dismissed: false, dismiss: noop, reveal: noop, openNotes: noop },
};

let host: HTMLDivElement | null = null;
let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});

afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
  host?.remove();
  host = null;
});

async function render(rightTab: 'files' | 'changes' | 'messages' = 'changes', sessionId?: string) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      createElement(
        SettingsProvider,
        null,
        createElement(
          WorkbenchChromeProvider,
          { value: { ...changesChrome, rightTab } },
          createElement(RightPane, {
            sessionId,
            activeTarget: null,
            sections: [],
            trees: createTreeStore(),
            rowChanges: new Map(),
            osDropSeam: false,
            reviewRepoChanges: undefined,
            // A local session with no repo would show the local panel's own empty state.
            changesModel: { kind: 'no-session' },
            onOpenFile: noop,
            onOpenMatch: noop,
            setMenu: noop,
            revealPath: noop,
            openExternalApp: noop,
            openWithChooser: noop,
            openAsSession: noop,
            copyToClipboard: noop,
            onDeleteFiles: noop,
            onFileRenamed: noop,
            onReviewScope: noop,
            reviewMode: false,
            reviewTitle: 'Review changes',
            onReview: noop,
            onRetryRepo: noop,
            onSetView: noop,
            onRefresh: noop,
            onOpenDiff: noop,
            onRepoContext: noop,
            onRepoHeadContextMenu: noop,
            onChangeContextMenu: noop,
            onAction: async () => {},
            onPickActiveRepo: noop,
            renderChip: () => null,
            mcp: {
              state:
                rightTab === 'messages'
                  ? {
                      enabled: true,
                      storeError: null,
                      loading: false,
                      sessions: {},
                      threads: [],
                      attention: [],
                      native: {},
                      notConnected: {},
                      awaitingApproval: [],
                      switchable: [],
                      youUnread: 0,
                      youUrgent: 0,
                      youUnreadByThread: [],
                      waitingAsks: 0,
                      requests: { open: [], ended: [] },
                      policy: emptyPolicyUi(),
                    }
                  : null,
              getThread: async () => null,
              send: async () => null,
              getAttachment: async () => null,
              markRead: noop,
              allowMore: noop,
              pause: noop,
              retry: noop,
              grantLifecycle: async () => null,
              getOwnerPermissions: async () => null,
              getActivity: async () => null,
              getActivityRow: async () => null,
              previewPolicy: async () => null,
              replayPolicy: async () => null,
              linkCodexThread: async () => ({ status: 'unavailable' as const }),
              codexPostureQuery: async () => ({ status: 'unavailable' as const }),
              revokeGrant: async () => true,
              allowOnce: async () => true,
              reviewLocalPolicy: async () => null,
              acknowledgeMigration: async () => ({ ok: true as const }),
              saveAssignment: async () => ({ ok: true as const }),
              saveProfile: async () => ({ ok: true as const }),
              deleteProfile: async () => ({ ok: true as const }),
              retryPolicy: async () => ({ ok: true as const }),
              answerPermission: async () => ({ ok: true as const }),
              answerRequest: async () => ({
                ok: false as const,
                reason: 'not_found' as const,
                message: '',
                request: null,
              }),
            },
            sessions: [],
            sidebarSelection: { kind: 'all' },
            sidebarSpaceName: null,
            selectedAgentHandle: null,
            messagesFilterHandle: null,
            onMessagesFilterHandleChange: noop,
            onOpenSettings: noop,
          }),
        ),
      ),
    );
  });
}

describe('right pane Changes tab', () => {
  it('with no picked agent, the Changes panel keeps only its title', async () => {
    await render();
    expect(host?.querySelector('#right-pane')?.textContent).toBe('Changes');
    expect(host?.querySelector('.panel-head__actions')).toBeNull();
  });
});

it('mounts Messages actions in the existing title row, with options last', async () => {
  await render('messages');
  const header = host?.querySelector('.panel-head');
  expect(header?.querySelector('.panel-title')?.textContent).toBe('Messages');
  expect(
    [...(header?.querySelectorAll('.panel-head__actions button') ?? [])].map((button) =>
      button.getAttribute('aria-label'),
    ),
  ).toEqual(['New message', 'Filter messages', 'Message options']);
  expect(host?.querySelector('.mcpmsg [role="toolbar"]')).toBeNull();
});

describe('right pane Files tab', () => {
  it('has Refresh, New and its menu in the title row', async () => {
    await render('files', 's1');
    const names = [...(host?.querySelectorAll('.panel-head button') ?? [])].map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(names).toEqual(['Refresh files', 'New file or folder', 'More for Files']);
    const add = host?.querySelector<HTMLButtonElement>('[aria-label="New file or folder"]');
    await act(async () => add?.click());
    const rows = [...document.querySelectorAll('.ctxmenu__item')].map((row) => row.textContent);
    expect(rows).toEqual(['New file', 'New folder', 'Attach directory…']);
  });

  it('keeps the search field away until its title’s menu asks, and puts it back on Escape', async () => {
    await render('files', 's1');
    const button = host?.querySelector<HTMLButtonElement>('[aria-label="More for Files"]');
    const field = () => host?.querySelector<HTMLElement>('.search');
    expect(field()?.hidden).toBe(true);
    await act(async () => button?.click());
    const row = document.querySelector<HTMLElement>('.ctxmenu__item');
    expect(row?.textContent).toBe('Search in files');
    await act(async () => row?.click());
    expect(field()?.hidden).toBe(false);
    expect(document.activeElement?.tagName).toBe('TEXTAREA');
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(field()?.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
  });
});
