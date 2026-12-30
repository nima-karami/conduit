// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AttentionRow } from './attention-row';

const { markRead, offersFor } = vi.hoisted(() => ({
  markRead: vi.fn(),
  offersFor: vi.fn(),
}));
vi.mock('./marks', () => ({
  markRead,
  offersFor,
  snooze: vi.fn(),
  mute: vi.fn(),
  unmute: vi.fn(),
}));

const entry = {
  key: 'message',
  kind: 'message',
  sessionId: null,
  threadId: 'thread',
  reason: 'message-to-you',
  handle: null,
  news: true,
} as const;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const row = (
  name: string,
  props: { history?: boolean; muted?: boolean; offline?: boolean } = {},
) => (
  <AttentionRow
    key={name}
    entry={entry}
    icon={null}
    name={name}
    label={name}
    detail="All checks passed"
    onOpen={vi.fn()}
    {...props}
  />
);
const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const items = () =>
  [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent?.trim());
const press = (target: Element, key: string) =>
  act(() =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
  );

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  offersFor.mockReturnValue({ markRead: true, snooze: true, mute: true });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('offers the same actions by button and right click', () => {
  act(() => root.render(row('Release notes')));
  act(() => button('Row actions').click());
  const actions = ['Open', 'Mark read', 'Snooze 10 minutes', 'Mute'];
  expect(items()).toEqual(actions);
  press(document.querySelector('[role="menu"]')!, 'Escape');
  act(() =>
    button('Release notes').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })),
  );
  expect(items()).toEqual(actions);
});

it('history offers Open and Unmute for a muted thread', () => {
  act(() => root.render(row('Release notes', { history: true, muted: true })));
  act(() => button('Row actions').click());
  expect(items()).toEqual(['Open', 'Unmute']);
  expect(button('Mark read')).toBeNull();
});

it('keeps an offline row visible with only the actions the state offers', () => {
  offersFor.mockReturnValue({ markRead: false, snooze: false, mute: false });
  act(() => root.render(row('Offline', { offline: true })));
  expect(button('Offline').closest('.attention-row')?.getAttribute('data-dimmed')).toBe('true');
  act(() => button('Row actions').click());
  expect(items()).toEqual(['Open']);
});

it('updates the open menu when the row stops offering Mark read', () => {
  act(() => root.render(row('First')));
  act(() => button('Row actions').click());
  expect(items()).toContain('Mark read');
  offersFor.mockReturnValue({ markRead: false, snooze: true, mute: true });
  act(() => root.render(row('First')));
  expect(items()).not.toContain('Mark read');
});

it('moves focus from an open menu to the next row or header when its owner disappears', async () => {
  const panel = (first: boolean, second: boolean) => (
    <div className="needs-pane">
      <div role="toolbar">
        <button type="button" aria-label="History">
          History
        </button>
      </div>
      {first && row('First')}
      {second && row('Second')}
    </div>
  );
  act(() => root.render(panel(true, true)));
  act(() => button('Row actions').click());
  act(() => document.querySelector<HTMLElement>('[role="menuitem"]')?.focus());
  expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull();
  await act(async () => root.render(panel(false, true)));
  expect(document.activeElement).toBe(button('Second'));
  act(() => button('Row actions').click());
  act(() => document.querySelector<HTMLElement>('[role="menuitem"]')?.focus());
  await act(async () => root.render(panel(false, false)));
  expect(document.activeElement).toBe(button('History'));
});

it('moves between rows with arrows and j/k, and restores focus after marking', async () => {
  const panel = (first: boolean, second: boolean) => (
    <div className="needs-pane">
      <div role="toolbar">
        <button type="button" aria-label="History">
          History
        </button>
      </div>
      {first && row('First')}
      {second && row('Second')}
    </div>
  );
  act(() => root.render(panel(true, true)));
  button('First').focus();
  press(button('First'), 'j');
  expect(document.activeElement).toBe(button('Second'));
  press(button('Second'), 'ArrowUp');
  expect(document.activeElement).toBe(button('First'));
  press(button('First'), 'ArrowDown');
  press(button('Second'), 'k');
  expect(document.activeElement).toBe(button('First'));
  press(button('First'), 'e');
  expect(markRead).toHaveBeenCalledWith(entry);
  await act(async () => root.render(panel(false, true)));
  expect(document.activeElement).toBe(button('Second'));
  await act(async () => root.render(panel(false, false)));
  expect(document.activeElement).toBe(button('History'));
});
