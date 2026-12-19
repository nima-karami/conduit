import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { type ChromeWindow, createWindowChrome } from '../../electron/window-chrome';

const CSS = readFileSync(join(__dirname, '../../webview/styles.css'), 'utf8');

function fakeWindow() {
  const events = new EventEmitter();
  const contents = new EventEmitter();
  const state = { fullScreen: false, destroyed: false };
  const send = vi.fn();
  const setWindowButtonPosition = vi.fn();
  const window = Object.assign(events, {
    isDestroyed: () => state.destroyed,
    isFullScreen: () => state.fullScreen,
    setWindowButtonPosition,
    webContents: Object.assign(contents, { send, isDestroyed: () => state.destroyed }),
  });
  const full = (on: boolean) => {
    state.fullScreen = on;
    events.emit(on ? 'enter-full-screen' : 'leave-full-screen');
  };
  return {
    window: window as unknown as ChromeWindow,
    events,
    contents,
    state,
    send,
    setWindowButtonPosition,
    full,
  };
}

const message = (fullScreen: boolean) => ['to-webview', { type: 'window:fullScreen', fullScreen }];

describe('traffic-light position (mac-app spec §4)', () => {
  it.each([
    ['aero', 'comfortable', { x: 28, y: 33 }],
    ['aero-dark', 'comfortable', { x: 28, y: 33 }],
    ['aero-dark', 'compact', { x: 28, y: 28 }],
    ['neon', 'comfortable', { x: 16, y: 21 }],
    ['neon', 'compact', { x: 16, y: 16 }],
  ] as const)('%s %s', (theme, density, expected) => {
    const chrome = createWindowChrome({ look: { theme, density } });
    expect(chrome.lightsPosition()).toEqual(expected);
  });

  it('is derived from the same bar heights and window padding as the stylesheet', () => {
    const bands = [...CSS.matchAll(/--density-band-h:\s*(\d+)px/g)].map((m) => Number(m[1]));
    const pads = [...CSS.matchAll(/--win-pad:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(bands).toHaveLength(2);
    expect(pads).toEqual([12, 0]);
    const [comfortable, compact] = bands.map((band) => Math.round(band * 1.5));
    for (const [density, bar] of [
      ['comfortable', comfortable],
      ['compact', compact],
    ] as const) {
      for (const [theme, pad] of [
        ['aero', 12],
        ['neon', 0],
      ] as const) {
        const { y } = createWindowChrome({ look: { theme, density } }).lightsPosition();
        // The buttons are 14 to 16 px tall across macOS versions.
        for (const height of [14, 16])
          expect(Math.abs(y + height / 2 - (pad + (bar ?? 0) / 2))).toBeLessThanOrEqual(2);
      }
    }
  });

  it('moves the lights of every open window when the look changes', () => {
    const chrome = createWindowChrome({ look: { theme: 'aero', density: 'comfortable' } });
    const a = fakeWindow();
    const b = fakeWindow();
    chrome.attach(a.window);
    chrome.attach(b.window);
    b.state.destroyed = true;
    b.events.emit('closed');
    chrome.setLook({ theme: 'neon', density: 'compact' });
    expect(a.setWindowButtonPosition).toHaveBeenCalledExactlyOnceWith({ x: 16, y: 16 });
    expect(b.setWindowButtonPosition).not.toHaveBeenCalled();
    chrome.setLook({ theme: 'neon', density: 'compact' });
    expect(a.setWindowButtonPosition).toHaveBeenCalledTimes(1);
  });

  it('leaves hidden lights alone in full screen and places them on exit', () => {
    const chrome = createWindowChrome({ look: { theme: 'aero', density: 'comfortable' } });
    const w = fakeWindow();
    chrome.attach(w.window);
    w.full(true);
    chrome.setLook({ theme: 'aero', density: 'compact' });
    expect(w.setWindowButtonPosition).not.toHaveBeenCalled();
    w.full(false);
    expect(w.setWindowButtonPosition).toHaveBeenCalledExactlyOnceWith({ x: 28, y: 28 });
  });
});

describe('window:fullScreen (mac-app spec §4)', () => {
  it('is sent on enter, on leave and on every renderer load', () => {
    const chrome = createWindowChrome({ look: { theme: 'aero', density: 'comfortable' } });
    const w = fakeWindow();
    chrome.attach(w.window);
    w.contents.emit('did-finish-load');
    expect(w.send.mock.calls).toEqual([message(false)]);
    w.full(true);
    w.contents.emit('did-finish-load');
    w.full(false);
    expect(w.send.mock.calls.slice(1)).toEqual([message(true), message(true), message(false)]);
  });

  it('sends nothing to a destroyed window', () => {
    const chrome = createWindowChrome({ look: { theme: 'aero', density: 'comfortable' } });
    const w = fakeWindow();
    chrome.attach(w.window);
    w.full(true);
    expect(w.send).toHaveBeenCalledTimes(1);
    w.state.destroyed = true;
    w.full(false);
    expect(w.send).toHaveBeenCalledTimes(1);
  });
});
