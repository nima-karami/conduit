// @vitest-environment jsdom
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setMotionSettings } from '../motion/allowed';
import { BackgroundView } from './background-view';

const frame = vi.hoisted(() => ({ step: undefined as ((seconds: number) => boolean) | undefined }));
vi.mock('../motion/frames', () => ({
  play(step: (seconds: number) => boolean, end: () => void) {
    frame.step = (seconds) => {
      const continues = step(seconds);
      if (!continues) end();
      return continues;
    };
    return () => {
      frame.step = undefined;
      end();
    };
  },
}));

let host: HTMLDivElement;
let root: Root;
const close = vi.fn();
const returned = vi.fn();

function Preview({ trigger, phone }: { trigger: HTMLButtonElement; phone: boolean }) {
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const page = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={page} />
      <BackgroundView
        settings={settings}
        update={(patch) => setSettings((now) => ({ ...now, ...patch }))}
        frame={page}
        trigger={trigger}
        returning={false}
        phone={phone}
        onClose={close}
        onReturned={returned}
      />
    </>
  );
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  setMotionSettings({ animations: false });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  close.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setMotionSettings({ animations: null });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = async (phone: boolean) => {
  const trigger = document.createElement('button');
  await act(async () => root.render(<Preview trigger={trigger} phone={phone} />));
};
const selected = () =>
  host
    .querySelector('.settings-background-tiles [aria-pressed="true"]')
    ?.getAttribute('aria-label');
const backdrop = () => host.querySelector<HTMLButtonElement>('.settings-background-dismiss');

function pointer(type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
  Object.assign(event, { isPrimary: true, pointerId: 1, pointerType: 'touch' });
  return act(async () => backdrop()?.dispatchEvent(event));
}

it('cycles backgrounds when swiped on a phone and keeps preview open on a tap', async () => {
  await show(true);
  expect(selected()).toBe('Liquid Night');
  await pointer('pointerdown', 180, 50);
  await pointer('pointerup', 70, 56);
  expect(selected()).toBe('Mist on the ridges');
  await pointer('pointerdown', 80, 50);
  await pointer('pointerup', 80, 50);
  await act(async () => backdrop()?.click());
  expect(close).not.toHaveBeenCalled();
  expect(host.querySelector('.settings-background-bar')?.hasAttribute('data-resting')).toBe(false);
});

it('paints droplets on the measured water frame while draining', async () => {
  setMotionSettings({ animations: true });
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  await show(false);
  await act(async () => {
    frame.step?.(0.475);
  });
  expect(host.querySelector('[role="dialog"]')?.getAttribute('data-flow-progress')).toBe('0.5');
  expect(host.querySelector('.settings-background-wave__drops')?.getAttribute('d')).toMatch(
    /a[0-9]/,
  );
});

it('closes a wide-screen preview when the background is clicked', async () => {
  await show(false);
  await act(async () => backdrop()?.click());
  expect(close).toHaveBeenCalledOnce();
});

it('wakes the phone controls when the bar had gone to rest', async () => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  setMotionSettings({ animations: true });
  await show(true);
  await act(async () => {
    frame.step?.(0.95);
  });
  const bar = host.querySelector('.settings-background-bar');
  await act(async () => vi.advanceTimersByTime(2600));
  expect(bar?.hasAttribute('data-resting')).toBe(true);
  await act(async () => backdrop()?.click());
  expect(bar?.hasAttribute('data-resting')).toBe(false);
  expect(close).not.toHaveBeenCalled();
});
