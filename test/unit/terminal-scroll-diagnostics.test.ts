// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { attachScrollDiagnostics } from '../../webview/terminal-scroll-diagnostics';

afterEach(() => vi.unstubAllGlobals());

it('cancels each queued snapshot before its terminal renderer is disposed', () => {
  const frames = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextId, callback);
    return nextId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const container = document.createElement('div');
  const viewport = container.appendChild(document.createElement('div'));
  viewport.className = 'xterm-viewport';
  const dispose = attachScrollDiagnostics(
    'session',
    {
      cols: 80,
      rows: 24,
      buffer: { active: { viewportY: 0, baseY: 0, length: 24, type: 'normal' } },
    },
    container,
  );

  container.dispatchEvent(new WheelEvent('wheel'));
  viewport.dispatchEvent(new Event('scroll'));
  expect(frames.size).toBe(2);
  dispose();
  expect(frames.size).toBe(0);
});
