// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostToWebview, WebviewToHost } from '../../src/protocol';

const h = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  pasteIntoTerminal: vi.fn(),
  listeners: new Set<(m: HostToWebview) => void>(),
  terms: [] as FakeTerm[],
  fits: 0,
  fitTo: { cols: 120, rows: 40 },
  roCallbacks: [] as (() => void)[],
  settings: { terminalFontSize: 13, fontMono: '', theme: 'dark', surfaceColor: '#000' },
}));

interface FakeTerm {
  cols: number;
  rows: number;
  options: Record<string, unknown>;
  written: string[];
  resets: number;
  focused: number;
  disposed: boolean;
  dataHandler: ((d: string) => void) | null;
  resize(cols: number, rows: number): void;
}

vi.mock('../../webview/bridge', () => ({
  post: (m: WebviewToHost) => h.posted.push(m),
  subscribe: (cb: (m: HostToWebview) => void) => {
    h.listeners.add(cb);
    return () => h.listeners.delete(cb);
  },
  windowsPty: undefined,
}));

vi.mock('../../webview/terminal-paste', () => ({ pasteIntoTerminal: h.pasteIntoTerminal }));

vi.mock('@xterm/xterm', () => ({
  Terminal: class implements FakeTerm {
    cols: number;
    rows: number;
    options: Record<string, unknown>;
    written: string[] = [];
    resets = 0;
    focused = 0;
    disposed = false;
    dataHandler: ((d: string) => void) | null = null;
    element: HTMLElement | undefined;
    textarea: HTMLTextAreaElement | undefined;
    unicode = { activeVersion: '6' };
    parser = {
      registerCsiHandler: () => ({ dispose() {} }),
      registerOscHandler: () => ({ dispose() {} }),
      registerDcsHandler: () => ({ dispose() {} }),
      registerEscHandler: () => ({ dispose() {} }),
    };
    constructor(opts: { cols: number; rows: number } & Record<string, unknown>) {
      this.cols = opts.cols;
      this.rows = opts.rows;
      this.options = { ...opts };
      h.terms.push(this);
    }
    loadAddon() {}
    open(parent: HTMLElement) {
      this.element = document.createElement('div');
      this.textarea = document.createElement('textarea');
      this.element.append(this.textarea);
      parent.appendChild(this.element);
    }
    write(data: string, cb?: () => void) {
      this.written.push(data);
      cb?.();
    }
    reset() {
      this.resets++;
    }
    focus() {
      this.focused++;
    }
    resize(cols: number, rows: number) {
      this.cols = cols;
      this.rows = rows;
    }
    onData(cb: (d: string) => void) {
      this.dataHandler = cb;
      return { dispose() {} };
    }
    dispose() {
      this.disposed = true;
    }
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    proposeDimensions() {
      return h.fitTo;
    }
    fit() {
      h.fits++;
      const t = h.terms[h.terms.length - 1];
      t.resize(h.fitTo.cols, h.fitTo.rows);
    }
  },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('../../webview/terminal-fonts', () => ({ terminalFontFamily: () => undefined }));
vi.mock('../../webview/terminal-gpu', () => ({
  terminalGpu: {
    register: () => () => {},
    setVisible: () => {},
    reportLoss: () => {},
    hasAddon: () => false,
  },
}));
vi.mock('../../webview/settings', () => ({
  useSettings: () => ({ settings: h.settings, update: () => {} }),
}));

import { RemotePane, type RemotePaneProps } from '../../webview/components/remote-pane';
import { MACHINES_STR } from '../../webview/machines-strings';

const REMOTE = { machineId: 'm-0000000b', sessionId: 'r1' };
const emit = async (m: HostToWebview) => {
  await act(async () => {
    for (const l of [...h.listeners]) l(m);
  });
};
const attachRequestId = (): number => {
  const m = h.posted.find((p) => p.type === 'remote:attach');
  if (m?.type !== 'remote:attach') throw new Error('no remote:attach posted');
  return m.requestId;
};
const attached = (
  drive = true,
  windowsPty: { backend: 'conpty'; buildNumber: number } | null = null,
): HostToWebview => ({
  type: 'remote:attached',
  requestId: attachRequestId(),
  result: {
    ok: true,
    viewId: 'v1',
    firstPaint: 'HELLO',
    size: { cols: 100, rows: 30 },
    windowsPty,
    drive,
  },
});
const sent = (type: WebviewToHost['type']) => h.posted.filter((p) => p.type === type);
const inputs = () => sent('remote:input').map((m) => (m.type === 'remote:input' ? m.data : ''));

let root: Root | null = null;
let host: HTMLElement;

async function updatePane(overrides: Partial<RemotePaneProps> = {}) {
  await act(async () =>
    root?.render(
      createElement(RemotePane, {
        remote: REMOTE,
        machineName: 'bee',
        label: 'Build',
        visible: true,
        ended: false,
        onReconnect: () => {},
        onClosed: () => {},
        ...overrides,
      }),
    ),
  );
}

async function renderPane(visible = true, overrides: Partial<RemotePaneProps> = {}) {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await updatePane({ visible, ...overrides });
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom lays nothing out; the pane fits only a host that has a size, as in the browser.
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 800,
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: () => 600,
  });
  class StubResizeObserver {
    constructor(cb: () => void) {
      h.roCallbacks.push(cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', {
    value: StubResizeObserver,
    configurable: true,
  });
});

beforeEach(() => {
  h.posted.length = 0;
  h.pasteIntoTerminal.mockClear();
  h.terms.length = 0;
  h.fits = 0;
  h.fitTo = { cols: 120, rows: 40 };
  h.roCallbacks.length = 0;
  h.settings.terminalFontSize = 13;
});

afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
  host?.remove();
});

describe('RemotePane', () => {
  it('creates the terminal only after attach and writes firstPaint', async () => {
    await renderPane();
    expect(sent('remote:attach')).toHaveLength(1);
    expect(h.terms).toHaveLength(0);

    await emit(attached(true, { backend: 'conpty', buildNumber: 22631 }));
    expect(h.terms).toHaveLength(1);
    const term = h.terms[0];
    expect([term.cols, term.rows]).toEqual([100, 30]);
    expect(term.options.windowsPty).toEqual({ backend: 'conpty', buildNumber: 22631 });
    expect(term.written).toContain('HELLO');
  });

  it('first keystroke sends resize then input', async () => {
    await renderPane();
    await emit(attached(true));
    const term = h.terms[0];

    term.dataHandler?.('l');
    expect(h.posted.slice(-2)).toEqual([
      {
        type: 'remote:resize',
        viewId: 'v1',
        claim: true,
        machineId: REMOTE.machineId,
        sessionId: REMOTE.sessionId,
        cols: 120,
        rows: 40,
      },
      { type: 'remote:input', machineId: REMOTE.machineId, sessionId: REMOTE.sessionId, data: 'l' },
    ]);

    term.dataHandler?.('s');
    expect(sent('remote:resize')).toHaveLength(1);
    expect(inputs()).toEqual(['l', 's']);
  });

  it('drive false sends no input', async () => {
    await renderPane();
    await emit(attached(false));
    h.terms[0].dataHandler?.('x');
    expect(sent('remote:input')).toHaveLength(0);
    expect(sent('remote:resize')).toHaveLength(0);
    const note = host.querySelector('.remote-pane-note');
    expect(note?.textContent).toBe(MACHINES_STR.readOnly('bee'));
    expect(note?.querySelector('[role=status]')?.getAttribute('aria-live')).toBe('polite');
    expect(
      [...host.querySelectorAll('button')].some((b) => b.textContent === MACHINES_STR.useThisSize),
    ).toBe(false);
  });

  it('frozen shows the offline note', async () => {
    await renderPane();
    await emit(attached(true));
    await emit({ type: 'remote:state', viewId: 'v1', state: 'frozen', since: null, size: null });
    expect(host.querySelector('.remote-pane')?.classList.contains('remote-pane--frozen')).toBe(
      true,
    );
    expect(host.querySelector('.remote-pane-note [role=status]')?.textContent).toBe(
      MACHINES_STR.paneOffline('bee'),
    );
    await emit({ type: 'remote:state', viewId: 'v1', state: 'live', since: null, size: null });
    expect(host.querySelector('.remote-pane')?.classList.contains('remote-pane--frozen')).toBe(
      false,
    );
  });

  it('unmount detaches and stops listening', async () => {
    await renderPane();
    await emit(attached(true));
    await act(async () => root?.unmount());
    root = null;
    expect(sent('remote:detach')).toEqual([{ type: 'remote:detach', viewId: 'v1' }]);
    expect(h.terms[0].disposed).toBe(true);
    expect(h.listeners.size).toBe(0);
  });

  it('a late attach reply after unmount is detached and renders nothing', async () => {
    await renderPane();
    await act(async () => root?.unmount());
    root = null;
    await emit(attached(true));
    expect(h.terms).toHaveLength(0);
    expect(sent('remote:detach')).toEqual([{ type: 'remote:detach', viewId: 'v1' }]);
  });

  it('a hidden pane never fits or sends a resize', async () => {
    await renderPane(false);
    await emit(attached(true));
    h.terms[0].dataHandler?.('a');
    expect(h.fits).toBe(0);
    expect(sent('remote:resize')).toHaveLength(0);
    expect(inputs()).toEqual(['a']);
  });

  it('a remote size change refits before the next input', async () => {
    await renderPane();
    await emit(attached(true));
    await emit({
      type: 'remote:state',
      viewId: 'v1',
      state: 'live',
      since: null,
      size: { cols: 90, rows: 20 },
    });
    expect([h.terms[0].cols, h.terms[0].rows]).toEqual([90, 20]);
    h.terms[0].dataHandler?.('k');
    expect(h.posted.slice(-2).map((m) => m.type)).toEqual(['remote:resize', 'remote:input']);
    expect(h.posted.slice(-2)[0]).toMatchObject({ cols: 120, rows: 40 });
  });

  it('only an owner reports a window resize, without claiming again', async () => {
    await renderPane();
    await emit(attached(true));
    const term = h.terms[0];
    const resize = async () =>
      act(async () => {
        for (const cb of h.roCallbacks) cb();
      });
    await emit({ type: 'remote:owner', viewId: 'v1', owner: { owner: 'other', name: 'Bee' } });
    await resize();
    expect(sent('remote:resize')).toHaveLength(0);
    await act(async () => term.dataHandler?.('a'));
    expect(sent('remote:resize')).toHaveLength(1);
    expect(sent('remote:resize')[0]).toMatchObject({ claim: true });
    await emit({ type: 'remote:owner', viewId: 'v1', owner: { owner: 'you', name: null } });
    h.fitTo = { cols: 125, rows: 45 };
    await resize();
    expect(sent('remote:resize')).toHaveLength(2);
    expect(sent('remote:resize')[1]).toMatchObject({
      viewId: 'v1',
      claim: false,
      cols: 125,
      rows: 45,
    });
    await act(async () => term.dataHandler?.('b'));
    expect(sent('remote:resize')).toHaveLength(2);
    expect(inputs()).toEqual(['a', 'b']);
  });

  it('with no owner event, typing takes the size and a different grid gives it back', async () => {
    await renderPane();
    await emit(attached(true));
    const term = h.terms[0];
    expect(host.textContent).toContain(MACHINES_STR.sizedFor('bee'));
    await act(async () => term.dataHandler?.('a'));
    expect(host.textContent).not.toContain(MACHINES_STR.sizedFor('bee'));
    await emit({
      type: 'remote:state',
      viewId: 'v1',
      state: 'live',
      since: null,
      size: { cols: 90, rows: 20 },
    });
    expect(host.textContent).toContain(MACHINES_STR.sizedFor('bee'));
    expect([term.cols, term.rows]).toEqual([90, 20]);
  });

  it('no input after exited', async () => {
    await renderPane();
    await emit(attached(true));
    await emit({ type: 'remote:state', viewId: 'v1', state: 'exited', since: null, size: null });
    h.terms[0].dataHandler?.('z');
    expect(sent('remote:input')).toHaveLength(0);
    await updatePane({ peerExited: true });
    expect(h.terms[0].written.at(-1)).toContain(MACHINES_STR.processExited);
    expect(host.querySelector('.remote-pane-note')?.textContent).toBe(MACHINES_STR.exited);
  });

  it('resync resets in place and does not detach', async () => {
    await renderPane();
    await emit(attached(true));
    const term = h.terms[0];
    await emit({ type: 'remote:state', viewId: 'v1', state: 'resyncing', since: null, size: null });
    expect(term.resets).toBe(0);
    expect(sent('remote:detach')).toHaveLength(0);
    expect(h.terms).toHaveLength(1);
    await emit({ type: 'remote:data', viewId: 'v1', data: 'fresh' });
    expect(term.resets).toBe(1);
    expect(term.written.at(-1)).toBe('fresh');
  });

  it("another view's data is ignored", async () => {
    await renderPane();
    await emit(attached(true));
    const term = h.terms[0];
    await emit({ type: 'remote:data', viewId: 'v-other', data: 'leak' });
    expect(term.written).not.toContain('leak');
  });

  it('a font size change refits before the next input', async () => {
    await renderPane();
    await emit(attached(true));
    const term = h.terms[0];
    h.settings.terminalFontSize = 15;
    await updatePane();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    term.dataHandler?.('q');
    expect(sent('remote:resize')).toHaveLength(1);
    expect(inputs()).toEqual(['q']);
  });
});

it.each([false, true])(
  'only writable and live panes request clipboard paste (drive=%s)',
  async (drive) => {
    await renderPane();
    await emit(attached(drive));
    const textarea = host.querySelector('textarea');
    if (!textarea) throw new Error('Terminal input did not mount');
    const key = (options: KeyboardEventInit) =>
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...options }),
      );
    await act(async () => {
      expect(key({ key: 'F10', shiftKey: true, ctrlKey: true })).toBe(true);
      expect(key({ key: 'ContextMenu', altKey: true })).toBe(true);
      key({ key: 'v', ctrlKey: true });
    });
    expect(h.pasteIntoTerminal).toHaveBeenCalledTimes(drive ? 1 : 0);
    await emit({ type: 'remote:state', viewId: 'v1', state: 'frozen', since: null, size: null });
    await act(async () => {
      key({ key: 'v', ctrlKey: true });
    });
    expect(h.pasteIntoTerminal).toHaveBeenCalledTimes(drive ? 1 : 0);
  },
);

it('keeps the last screen on link loss and offers Reconnect', async () => {
  const onReconnect = vi.fn();
  await renderPane(true, { onReconnect });
  await emit(attached());
  await emit({ type: 'remote:state', viewId: 'v1', state: 'frozen', since: null, size: null });
  expect(h.terms[0].written).toContain('HELLO');
  expect(host.querySelector('.remote-pane-note')?.textContent).toContain('bee is offline');
  await act(async () => host.querySelector<HTMLButtonElement>('[data-reconnect-machine]')?.click());
  expect(onReconnect).toHaveBeenCalledOnce();
});

it('opens an offline agent without attaching and automatically attaches when it returns', async () => {
  await renderPane(true, { offline: true, folder: '/remote/folder' });
  expect(host.textContent).toContain('Build');
  expect(host.textContent).toContain('/remote/folder');
  expect(host.textContent).toContain('Reconnect');
  expect(sent('remote:attach')).toHaveLength(0);
  await updatePane({ offline: false, folder: '/remote/folder' });
  expect(sent('remote:attach')).toHaveLength(1);
  await emit(attached());
  expect(h.terms[0].written).toContain('HELLO');
});

it('keeps the last screen and says Session ended if its row disappears', async () => {
  await renderPane();
  await emit(attached());
  await updatePane({ ended: true });
  expect(h.terms[0].written).toContain('HELLO');
  expect(h.terms[0].disposed).toBe(false);
  expect(host.querySelector('.remote-pane-note')?.textContent).toBe('Session ended');
});

it('retains the screen when resync starts and the session ends before a fresh paint', async () => {
  await renderPane();
  await emit(attached());
  const state = (status: 'resyncing' | 'exited'): HostToWebview => ({
    type: 'remote:state',
    viewId: 'v1',
    state: status,
    since: null,
    size: null,
  });
  await emit(state('resyncing'));
  expect(h.terms[0].resets).toBe(0);
  await emit(state('exited'));
  expect(h.terms[0].resets).toBe(0);
  expect(h.terms[0].written).toContain('HELLO');
});

it.each([
  { offline: true },
  { ended: true },
  { unavailable: 'server' as const },
  { unavailable: 'removed' as const },
])('keeps the screen and guards input, resize and paste when unavailable %j', async (overrides) => {
  await renderPane();
  await emit(attached());
  await emit({ type: 'remote:owner', viewId: 'v1', owner: { owner: 'you', name: null } });
  await updatePane(overrides);
  const term = h.terms[0];
  const count = sent('remote:resize').length;
  term.dataHandler?.('q');
  expect(inputs()).toEqual([]);
  h.fitTo = { cols: 140, rows: 45 };
  await act(async () => {
    for (const callback of h.roCallbacks) callback();
  });
  expect(sent('remote:resize')).toHaveLength(count);
  await act(async () =>
    host.querySelector('textarea')?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'v',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(h.pasteIntoTerminal).not.toHaveBeenCalled();
  expect(term.written).toContain('HELLO');
  if (overrides.unavailable === 'server')
    expect(host.textContent).toContain(MACHINES_STR.paneServerRestart);
  if (overrides.unavailable === 'removed') expect(host.textContent).toContain('bee was removed');
});

it('a relay exit followed by machine removal preserves the screen and reports removal', async () => {
  await renderPane();
  await emit(attached());
  await emit({ type: 'remote:state', viewId: 'v1', state: 'exited', since: null, size: null });
  await updatePane({ unavailable: 'removed' });
  expect(host.querySelector('[role=status]')?.textContent).toBe('bee was removed');
  expect(h.terms[0].written).toEqual(['HELLO']);
});

it.each([{ offline: true }, { ended: true }])(
  'disables Close while unavailable %j',
  async (state) => {
    await renderPane();
    await emit(attached());
    await updatePane(state);
    const close = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === MACHINES_STR.closeSession,
    );
    expect(close?.disabled).toBe(true);
    await act(async () => close?.click());
    expect(sent('remote:close')).toHaveLength(0);
  },
);
