import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { THEMES } from '../../../../packages/workspace/themes/registry';
import { readStyles } from '../../../../test/helpers/styles';
import { type ChromeWindow, createWindowChrome } from './window-chrome';

const CSS = readStyles();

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
    ['liquid-night', 'comfortable', { x: 28, y: 33 }],
    ['liquid-night', 'compact', { x: 28, y: 28 }],
  ] as const)('%s %s', (theme, density, expected) => {
    const chrome = createWindowChrome({ look: { theme, density } });
    expect(chrome.lightsPosition()).toEqual(expected);
  });

  it('is derived from the same bar heights and window padding as the stylesheet', () => {
    const bands = [...CSS.matchAll(/--density-band-h:\s*(\d+)px/g)].map((m) => Number(m[1]));
    const pads = [...CSS.matchAll(/--win-pad:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(bands).toHaveLength(2);
    expect(pads).toEqual(THEMES.map((t) => t.windowPad));
    const [comfortable, compact] = bands.map((band) => Math.round(band * 1.5));
    for (const [density, bar] of [
      ['comfortable', comfortable],
      ['compact', compact],
    ] as const) {
      for (const { id: theme, windowPad: pad } of THEMES) {
        const { y } = createWindowChrome({ look: { theme, density } }).lightsPosition();
        // The buttons are 14 to 16 px tall across macOS versions.
        for (const height of [14, 16])
          expect(Math.abs(y + height / 2 - (pad + (bar ?? 0) / 2))).toBeLessThanOrEqual(2);
      }
    }
  });

  it('moves the lights of every open window when the look changes', () => {
    const chrome = createWindowChrome({ look: { theme: 'liquid-night', density: 'comfortable' } });
    const a = fakeWindow();
    const b = fakeWindow();
    chrome.attach(a.window);
    chrome.attach(b.window);
    b.state.destroyed = true;
    b.events.emit('closed');
    chrome.setLook({ theme: 'liquid-night', density: 'compact' });
    expect(a.setWindowButtonPosition).toHaveBeenCalledExactlyOnceWith({ x: 28, y: 28 });
    expect(b.setWindowButtonPosition).not.toHaveBeenCalled();
    chrome.setLook({ theme: 'liquid-night', density: 'compact' });
    expect(a.setWindowButtonPosition).toHaveBeenCalledTimes(1);
  });

  it('leaves hidden lights alone in full screen and places them on exit', () => {
    const chrome = createWindowChrome({ look: { theme: 'liquid-night', density: 'comfortable' } });
    const w = fakeWindow();
    chrome.attach(w.window);
    w.full(true);
    chrome.setLook({ theme: 'liquid-night', density: 'compact' });
    expect(w.setWindowButtonPosition).not.toHaveBeenCalled();
    w.full(false);
    expect(w.setWindowButtonPosition).toHaveBeenCalledExactlyOnceWith({ x: 28, y: 28 });
  });
});

describe('window:fullScreen (mac-app spec §4)', () => {
  it('is sent on enter, on leave and on every renderer load', () => {
    const chrome = createWindowChrome({ look: { theme: 'liquid-night', density: 'comfortable' } });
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
    const chrome = createWindowChrome({ look: { theme: 'liquid-night', density: 'comfortable' } });
    const w = fakeWindow();
    chrome.attach(w.window);
    w.full(true);
    expect(w.send).toHaveBeenCalledTimes(1);
    w.state.destroyed = true;
    w.full(false);
    expect(w.send).toHaveBeenCalledTimes(1);
  });
});
