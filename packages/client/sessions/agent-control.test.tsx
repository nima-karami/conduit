// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ControlState } from '../terminal/terminal-control';
import { AgentControl } from './agent-control';

const IDLE: ControlState = {
  person: null,
  you: false,
  asked: [],
  waiting: null,
  missed: 0,
  kept: 0,
};
const NAMES: Record<string, string> = { sam: 'Sam', me: 'Nima' };
let stop = async () => {};
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
  await stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function show(first: Partial<ControlState>, mayTake = true) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const on = { take: vi.fn(), release: vi.fn(), answer: vi.fn(), kept: vi.fn() };
  const set = (state: Partial<ControlState>) =>
    act(async () =>
      root.render(
        <AgentControl
          state={{ ...IDLE, ...state }}
          me="me"
          personOf={(id) => ({ id, name: NAMES[id] })}
          mayTake={mayTake}
          onTake={on.take}
          onRelease={on.release}
          onAnswer={on.answer}
          onKept={on.kept}
        />,
      ),
    );
  stop = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  await set(first);
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
    );
  const picture = () => host.querySelector('[role=img]')?.getAttribute('aria-label');
  const spoken = () => host.querySelector('.sr-only')?.textContent;
  return { on, set, button, picture, spoken, host };
}

it('shows who types and takes control with one press', async () => {
  const view = await show({ person: 'sam' });
  expect(view.picture()).toBe('Sam');
  view.button('Take control')?.click();
  expect(view.on.take).toHaveBeenCalledOnce();
  await view.set({ person: 'me', you: true });
  expect(view.picture()).toBeUndefined();
  expect(view.host.querySelector('button')).toBeNull();
  expect(view.spoken()).toBe('You are in control');
});
it('someone who may only look sees the picture and no button', async () => {
  const view = await show({ person: 'sam' }, false);
  expect(view.picture()).toBe('Sam');
  await view.set({ person: 'sam', missed: 1 });
  expect(view.host.querySelector('button')).toBeNull();
  expect(view.spoken()).toBe('');
});
it('a key without control points at the button for a moment', async () => {
  const view = await show({ person: 'sam' });
  const pointed = () => view.button('Take control')?.hasAttribute('data-pointed');
  expect(pointed()).toBe(false);
  await view.set({ person: 'sam', missed: 1 });
  expect(pointed()).toBe(true);
  expect(view.spoken()).toBe('Take control to type');
  await act(async () => vi.advanceTimersByTime(1000));
  await view.set({ person: 'sam', missed: 2 });
  await act(async () => vi.advanceTimersByTime(1000));
  expect(pointed()).toBe(true);
  await act(async () => vi.advanceTimersByTime(500));
  expect(pointed()).toBe(false);
});
it('a request can be taken back, and says so when it was kept', async () => {
  const view = await show({ person: 'sam', waiting: Date.now() + 30_000 });
  view.button('Cancel the request')?.click();
  expect(view.on.release).toHaveBeenCalledOnce();
  await view.set({ person: 'sam', kept: 1 });
  expect(view.on.kept).toHaveBeenCalledExactlyOnceWith('Sam is still in control');
  expect(view.button('Take control')).toBeDefined();
  // Between somebody's own devices it moves at once.
  await view.set({ person: 'me', waiting: Date.now() + 30_000 });
  expect(view.button('Take control')).toBeDefined();
});
it('asks whoever is in control, and counts down', async () => {
  const view = await show({
    person: 'me',
    you: true,
    asked: [{ person: 'sam', until: Date.now() + 30_000 }],
  });
  const ask = view.host.querySelector('[role=group]');
  expect(ask?.getAttribute('aria-label')).toBe('Sam wants control');
  expect(ask?.textContent).toContain('30 s');
  await act(async () => vi.advanceTimersByTime(2000));
  expect(ask?.textContent).toContain('28 s');
  view.button('Keep')?.click();
  expect(view.on.answer).toHaveBeenLastCalledWith('sam', false);
  view.button('Allow')?.click();
  expect(view.on.answer).toHaveBeenLastCalledWith('sam', true);
});
it('puts one question in the bar at a time', async () => {
  const until = Date.now() + 30_000;
  const view = await show({
    person: 'me',
    you: true,
    asked: [
      { person: 'sam', until },
      { person: 'kim', until },
    ],
  });
  expect(view.host.querySelectorAll('[role=group]')).toHaveLength(1);
});
