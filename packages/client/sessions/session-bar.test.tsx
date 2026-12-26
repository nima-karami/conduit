// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { SessionBar } from './session-bar';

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
