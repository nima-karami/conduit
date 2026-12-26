import type { HostToWebview } from '@conduit/workspace/protocol';
import type { AppSettings } from '@conduit/workspace/settings';
import { themeById } from '@conduit/workspace/themes';
import type { BrowserWindow, Point, WebContents } from 'electron';

export type ChromeLook = Pick<AppSettings, 'density' | 'theme'>;

export type ChromeWindow = Pick<
  BrowserWindow,
  'on' | 'isDestroyed' | 'isFullScreen' | 'setWindowButtonPosition'
> & { webContents: Pick<WebContents, 'on' | 'send' | 'isDestroyed'> };

export interface WindowChromeDeps {
  look: ChromeLook;
}

export interface WindowChrome {
  /** The `trafficLightPosition` for a window about to be created. */
  lightsPosition(): Point;
  attach(window: ChromeWindow): void;
  setLook(look: ChromeLook): void;
}

// Mirrors --density-topbar-h and --win-pad; window-chrome.test.ts fails if the stylesheets move.
const BAR_HEIGHT: Record<ChromeLook['density'], number> = { comfortable: 57, compact: 47 };
const LIGHTS_INSET = 16;
// Half the lights' height, as tuned on real hardware; see docs/specs/archive/2026-08-08-mac-topbar-layout.md.
const LIGHTS_HALF_HEIGHT = 7.5;

function positionFor({ density, theme }: ChromeLook): Point {
  const pad = themeById(theme).windowPad;
  return {
    x: pad + LIGHTS_INSET,
    y: Math.round(pad + BAR_HEIGHT[density] / 2 - LIGHTS_HALF_HEIGHT),
  };
}

export function createWindowChrome(deps: WindowChromeDeps): WindowChrome {
  const windows = new Set<ChromeWindow>();
  let position = positionFor(deps.look);

  const place = (window: ChromeWindow) => {
    // The lights are hidden in full screen; leaving it places them.
    if (!window.isDestroyed() && !window.isFullScreen()) window.setWindowButtonPosition(position);
  };

  return {
    lightsPosition: () => position,
    attach(window) {
      windows.add(window);
      const send = (fullScreen: boolean) => {
        if (window.isDestroyed() || window.webContents.isDestroyed()) return;
        window.webContents.send('to-webview', {
          type: 'window:fullScreen',
          fullScreen,
        } satisfies HostToWebview);
      };
      window.on('enter-full-screen', () => send(true));
      window.on('leave-full-screen', () => {
        send(false);
        place(window);
      });
      window.webContents.on('did-finish-load', () => {
        if (!window.isDestroyed()) send(window.isFullScreen());
      });
      window.on('closed', () => windows.delete(window));
    },
    setLook(look) {
      const next = positionFor(look);
      if (next.x === position.x && next.y === position.y) return;
      position = next;
      for (const window of windows) place(window);
    },
  };
}
