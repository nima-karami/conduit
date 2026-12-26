// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { usePhoneViewport, useVisibleHeight, visibleHeight } from './phone-viewport';

it('publishes only the settled keyboard height and clears it when the keyboard closes', async () => {
  vi.useFakeTimers();
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, scale: 1 });
  const original = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
  const root = createRoot(document.createElement('div'));
  const height = () => document.documentElement.style.getPropertyValue('--phone-viewport-height');
  function Phone() {
    usePhoneViewport(true);
    return null;
  }
  function resize(next: number) {
    viewport.height = next;
    viewport.dispatchEvent(new Event('resize'));
  }
  try {
    await act(async () => root.render(<Phone />));
    expect(height()).toBe('');
    resize(670);
    await vi.advanceTimersByTimeAsync(60);
    resize(600);
    await vi.advanceTimersByTimeAsync(60);
    resize(540);
    expect(height()).toBe('');
    await vi.advanceTimersByTimeAsync(120);
    expect(height()).toBe('540px');
    resize(window.innerHeight);
    await vi.advanceTimersByTimeAsync(120);
    expect(height()).toBe('');
  } finally {
    await act(async () => root.unmount());
    if (original) Object.defineProperty(window, 'visualViewport', original);
    else Reflect.deleteProperty(window, 'visualViewport');
    env.IS_REACT_ACT_ENVIRONMENT = before;
    vi.useRealTimers();
  }
});

it('places script-positioned popups above the keyboard, and ignores pinch zoom', async () => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, scale: 1 });
  const original = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
  const root = createRoot(document.createElement('div'));
  let seen = 0;
  function Popup() {
    seen = useVisibleHeight();
    return null;
  }
  const resize = (height: number) =>
    act(async () => {
      viewport.height = height;
      viewport.dispatchEvent(new Event('resize'));
    });
  try {
    await act(async () => root.render(<Popup />));
    await resize(window.innerHeight - 300);
    expect(seen).toBe(window.innerHeight - 300);
    await resize(window.innerHeight - 40);
    expect(seen).toBe(window.innerHeight);
    viewport.scale = 2;
    viewport.height = window.innerHeight / 2;
    expect(visibleHeight()).toBe(window.innerHeight);
  } finally {
    await act(async () => root.unmount());
    if (original) Object.defineProperty(window, 'visualViewport', original);
    else Reflect.deleteProperty(window, 'visualViewport');
    env.IS_REACT_ACT_ENVIRONMENT = before;
  }
});
