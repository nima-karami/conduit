// @vitest-environment jsdom
import type { HostToWebview, TimedMessage } from '@conduit/workspace/protocol';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { SessionBar } from './session-bar';

const bus = vi.hoisted(() => ({ emit: (_message: HostToWebview): void => {} }));
vi.mock('../bridge', async (original) => ({
  ...(await original<typeof import('../bridge')>()),
  // The timers' store listens first and for good; nothing else here does.
  subscribe: (listener: (message: HostToWebview) => void) => {
    bus.emit = listener;
    return () => {};
  },
}));

const ARMED: TimedMessage = {
  id: 'tm-1',
  sessionId: 'agent',
  message: 'Continue',
  kind: 'once',
  nextAt: Date.now() + 30 * 60_000,
  maxRepeats: 1,
  firedCount: 0,
  state: 'armed',
  origin: 'manual',
  createdAt: 0,
};

it('opens the session menu from a dedicated button and keeps the name in its accessible label', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const element = document.createElement('div');
  const root = createRoot(element);
  const openMenu = vi.fn();
  try {
    await act(async () =>
      root.render(
        <SessionBar
          sessionId="agent"
          name="Checkout refactor"
          role="Worker"
          visible
          onSessionMenu={openMenu}
          onPermissions={vi.fn()}
          onOpen={vi.fn()}
          onScheduleMenu={vi.fn()}
        />,
      ),
    );
    const menu = element.querySelector<HTMLButtonElement>(
      'button[aria-label="Session menu for Checkout refactor"]',
    );
    expect(menu?.textContent).toBe('');
    expect(menu?.title).toBe('Session menu for Checkout refactor');
    await act(async () => menu?.click());
    expect(openMenu).toHaveBeenCalledWith(expect.anything(), true);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('carries a split half’s name before the controls and its close after them', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const element = document.createElement('div');
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <SessionBar
          sessionId="agent"
          name="Checkout refactor"
          visible
          split={{ name: <span>Peer</span>, close: <button type="button">Close split</button> }}
          onSessionMenu={vi.fn()}
          onPermissions={vi.fn()}
          onOpen={vi.fn()}
          onScheduleMenu={vi.fn()}
        />,
      ),
    );
    const bar = element.querySelector('.session-bar.termhost__bar');
    expect(bar?.textContent).toMatch(/^Peer.*Close split$/);
    expect(element.querySelectorAll('.session-bar')).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('says nothing about timed messages until one is armed, and gives focus on when it goes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  const notice = () => element.querySelector<HTMLButtonElement>('.session-bar__schedule');
  const say = (schedules: TimedMessage[]) =>
    act(async () => bus.emit({ type: 'timer:state', schedules, jobs: [], offer: null }));
  try {
    await act(async () =>
      root.render(
        <SessionBar
          sessionId="agent"
          name="Checkout refactor"
          visible
          onSessionMenu={vi.fn()}
          onPermissions={vi.fn()}
          onOpen={vi.fn()}
          onScheduleMenu={vi.fn()}
        />,
      ),
    );
    expect(notice()).toBeNull();
    await say([ARMED]);
    expect(notice()?.textContent).toMatch(/^in (30m|29m)/);
    notice()?.focus();
    await say([]);
    expect(notice()).toBeNull();
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      'Session menu for Checkout refactor',
    );
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.unstubAllGlobals();
  }
});
