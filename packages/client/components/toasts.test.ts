// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HostToWebview } from '../../workspace/protocol';
import { requestHost } from '../host-request';
import { __resetToastsForTest, pushToast } from '../overlays/toast-store';
import { projectAnnouncer } from '../project-announcer';
import { SERVICE_UNAVAILABLE_COPY } from '../shell/server-unavailable';
import {
  type WorkbenchChromeContextValue,
  WorkbenchChromeProvider,
} from '../shell/workbench-chrome-state';
import { Toasts } from './toasts';

vi.mock('../host-request', () => ({ requestHost: vi.fn() }));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  __resetToastsForTest();
  vi.mocked(requestHost).mockReset();
});

const noop = () => {};
const chrome: WorkbenchChromeContextValue = {
  rightOpen: false,
  rightTab: 'files',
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

function mount(): void {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root?.render(createElement(WorkbenchChromeProvider, { value: chrome }, createElement(Toasts))),
  );
}

describe('Toasts', () => {
  it('shows the short mark count and announces the full action', () => {
    mount();
    act(() => {
      pushToast({ message: '3 read', announcement: '3 marked read', variant: 'info' });
    });
    const rendered = document.querySelector('.toast__msg');
    expect(rendered?.textContent).toBe('3 read');
    expect(rendered?.getAttribute('aria-hidden')).toBe('true');
    expect(document.querySelector('.toast [role="status"]')?.textContent).toBe('3 marked read');
  });

  it('renders a command as a code element after the message, with no literal backticks', () => {
    mount();
    act(() => {
      pushToast({
        message: 'Go needs gopls — install with',
        code: 'go install x',
        variant: 'info',
      });
    });
    const msg = document.querySelector('.toast__msg');
    expect(msg?.querySelector('code.toast__code')?.textContent).toBe('go install x');
    expect(msg?.textContent).toBe('Go needs gopls — install with go install x');
    expect(msg?.textContent).not.toContain('`');
  });

  it('renders no code element for a plain toast', () => {
    mount();
    act(() => {
      pushToast({ message: 'Saved elsewhere', variant: 'info' });
    });
    expect(document.querySelector('.toast__msg')?.textContent).toBe('Saved elsewhere');
    expect(document.querySelector('.toast__code')).toBeNull();
  });
  it('shows a move refusal in the visible error toast and accessible announcement', async () => {
    mount();
    const message = "Links data couldn't be read, so moving sessions into spaces is paused.";
    vi.mocked(requestHost).mockResolvedValue({
      type: 'session:opResult',
      requestId: 1,
      ok: false,
      reason: 'links-unavailable',
      message,
    } satisfies HostToWebview);
    await act(async () => {
      projectAnnouncer.moveSession('s1', 'p1', { session: 'Agent', target: 'Work' }, vi.fn());
    });
    expect(document.querySelector('.toast--error[role="alert"] .toast__msg')?.textContent).toBe(
      message,
    );
    expect(projectAnnouncer.getSnapshot()).toBe(message);
  });

  it.each([
    "Couldn't delete the space. Its sessions are still in it.",
    'The delete partly went through. The sessions left the space, and the space remains.',
  ])('shows the host delete refusal verbatim in the visible toast: %s', async (message) => {
    mount();
    vi.mocked(requestHost).mockResolvedValue({
      type: 'session:opResult',
      requestId: 1,
      ok: false,
      reason: 'delete-failed',
      message,
    } satisfies HostToWebview);
    await act(async () => projectAnnouncer.deleteSpace('p1', 'Work'));
    expect(document.querySelector('.toast--error[role="alert"] .toast__msg')?.textContent).toBe(
      message,
    );
    expect(projectAnnouncer.getSnapshot()).toBe(message);
  });
  it.each([
    ['server-unavailable', SERVICE_UNAVAILABLE_COPY],
    ['delete-failed', "Couldn't delete the space."],
  ] as const)(
    'shows fallback copy for a %s delete refusal without a message',
    async (reason, message) => {
      mount();
      vi.mocked(requestHost).mockResolvedValue({
        type: 'session:opResult',
        requestId: 1,
        ok: false,
        reason,
      } satisfies HostToWebview);
      await act(async () => projectAnnouncer.deleteSpace('p1', 'Work'));
      expect(document.querySelector('.toast--error[role="alert"] .toast__msg')?.textContent).toBe(
        message,
      );
      expect(projectAnnouncer.getSnapshot()).toBe(message);
    },
  );
});
