// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkState } from '../../src/contracts/network-state';
import type { HostToWebview, WebviewToHost } from '../../src/protocol';

const h = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  pasteIntoTerminal: vi.fn(),
  listeners: new Set<(m: HostToWebview) => void>(),
  terms: [] as FakeTerm[],
  fits: 0,
  writeBarriers: [] as (() => void)[],
  fitTo: { cols: 120, rows: 40 },
  measuredRows: null as (() => number) | null,
  measuredCols: null as (() => number) | null,
  roCallbacks: [] as (() => void)[],
  mac: false,
  selectAll: vi.fn(),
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
    getSelection = () => 'picked text';
    clearSelection() {}
    selectAll = h.selectAll;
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
      this.textarea.className = 'xterm-helper-textarea';
      this.element.append(this.textarea);
      parent.appendChild(this.element);
    }
    write(data: string, cb?: () => void) {
      this.written.push(data);
      if (cb) h.writeBarriers.push(cb);
    }
    reset() {
      this.resets++;
    }
    focus() {
      if (this.element?.closest('[style*="display: none"]')) return;
      this.focused++;
      this.textarea?.focus();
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
      return { cols: h.measuredCols?.() ?? h.fitTo.cols, rows: h.measuredRows?.() ?? h.fitTo.rows };
    }
    fit() {
      h.fits++;
      const t = h.terms[h.terms.length - 1];
      t.resize(h.fitTo.cols, h.measuredRows?.() ?? h.fitTo.rows);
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
vi.mock('../../webview/shortcuts', async (orig) => ({
  ...(await orig<typeof import('../../webview/shortcuts')>()),
  get isMac() {
    return h.mac;
  },
}));
vi.mock('../../webview/settings', () => ({
  useSettings: () => ({ settings: h.settings, update: () => {} }),
}));

import { RemotePane, type RemotePaneProps } from '../../webview/components/remote-pane';
import {
  asKeyboardLanding,
  cancelDocFocus,
  requestDocFocus,
  terminalFocusKey,
} from '../../webview/focus-targets';
import { MACHINES_STR } from '../../webview/machines-strings';
import { remoteKeyId } from '../../webview/remote-sessions';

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
  // jsdom has none; a pane that never reports leaving stays on screen.
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    value: class {
      observe() {}
      disconnect() {}
    },
    configurable: true,
  });
});

beforeEach(() => {
  h.writeBarriers.length = 0;
  h.posted.length = 0;
  h.pasteIntoTerminal.mockClear();
  h.terms.length = 0;
  h.fits = 0;
  h.fitTo = { cols: 120, rows: 40 };
  h.measuredRows = null;
  h.measuredCols = null;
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
  it('the mounted but hidden terminal takes the pending keyboard focus when shown', async () => {
    await renderPane(false);
    await emit(attached(true));
    const editor = document.body.appendChild(document.createElement('textarea'));
    editor.focus();
    try {
      asKeyboardLanding(() => requestDocFocus(terminalFocusKey(remoteKeyId(REMOTE))));
      expect(document.activeElement).toBe(editor);
      await updatePane({ visible: true });
      expect(document.activeElement).toBe(host.querySelector('.remote-pane textarea'));
    } finally {
      cancelDocFocus();
      editor.remove();
    }
  });

  it('a keyboard focus request waits for a visible remote terminal to attach', async () => {
    await renderPane(true);
    const editor = document.body.appendChild(document.createElement('textarea'));
    editor.focus();
    try {
      asKeyboardLanding(() => requestDocFocus(terminalFocusKey(remoteKeyId(REMOTE))));
      await emit(attached(true));
      expect(document.activeElement).toBe(host.querySelector('.remote-pane textarea'));
    } finally {
      cancelDocFocus();
      editor.remove();
    }
  });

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
    await emit({
      type: 'remote:state',
      viewId: 'v1',
      state: 'live',
      since: null,
      size: { cols: 120, rows: 40 },
    });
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
    await emit({
      type: 'remote:state',
      viewId: 'v1',
      state: 'live',
      since: null,
      size: { cols: 120, rows: 40 },
    });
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

  it('routes pointer-generated cursor bytes without taking the size', async () => {
    await renderPane();
    await emit(attached(true));
    const term = h.terms[0];
    const target = host.querySelector('.remote-pane-body');
    if (!target) throw new Error('missing xterm host');
    target.addEventListener('wheel', () => term.dataHandler?.('\x1b[A'));
    document.addEventListener('mouseup', () => term.dataHandler?.('\x1b[D'), { once: true });
    await act(async () =>
      target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -140 })),
    );
    await act(async () => {
      target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, altKey: true }));
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, altKey: true }));
    });
    expect(sent('remote:resize')).toEqual([]);
    expect(inputs()).toEqual(['\x1b[A', '\x1b[D']);
    await act(async () => term.dataHandler?.('\x1b[A'));
    expect(sent('remote:resize')).toHaveLength(1);
  });

  it('keeps the mirror font stable at the vertical scrollbar threshold', async () => {
    await renderPane();
    await emit(attached(true));
    const term = h.terms[0];
    const viewport = host.querySelector<HTMLElement>('.terminal-grid-scroll');
    if (!viewport) throw new Error('missing mirror viewport');
    // A classic scrollbar costs two columns here. The smaller font fits vertically.
    let previousFont = 12;
    h.measuredCols = () =>
      viewport.classList.contains('terminal-grid-scroll--mirror') || previousFont >= 12.5 ? 96 : 98;
    term.options.fontSize = 12;
    const measured: number[] = [];
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        for (const resize of h.roCallbacks) resize();
      });
      previousFont = Number(term.options.fontSize);
      measured.push(previousFont);
    }
    expect(measured).toEqual([12, 12, 12, 12]);
  });

  it('the size button measures without the hint or mirror scrollbar and sends one claim', async () => {
    await renderPane();
    await emit(attached(true));
    await emit({ type: 'remote:owner', viewId: 'v1', owner: { owner: 'other', name: 'Mac' } });
    const hint = host.querySelector<HTMLElement>('.terminal-size-hint');
    const scroller = host.querySelector<HTMLElement>('.terminal-grid-scroll');
    if (!hint || !scroller) throw new Error('missing mirror chrome');
    h.measuredRows = () =>
      hint.style.display === 'none' &&
      scroller.style.overflowX === 'hidden' &&
      scroller.style.overflowY === 'hidden' &&
      scroller.style.scrollbarGutter === 'auto'
        ? 40
        : 38;
    await act(async () => hint.querySelector('button')?.click());
    expect(sent('remote:resize')).toEqual([
      {
        type: 'remote:resize',
        viewId: 'v1',
        machineId: REMOTE.machineId,
        sessionId: REMOTE.sessionId,
        claim: true,
        cols: 120,
        rows: 40,
      },
    ]);
    expect(hint.style.display).toBe('');
    expect(scroller.style.overflowX).toBe('');
    expect(scroller.style.overflowY).toBe('');
    expect(scroller.style.scrollbarGutter).toBe('');
    expect(scroller.classList.contains('terminal-grid-scroll--mirror')).toBe(true);
  });

  it('Ctrl+C reaches the PTY during view resync without a size claim', async () => {
    await renderPane();
    await emit(attached(true));
    await emit({ type: 'remote:state', viewId: 'v1', state: 'resyncing', since: null, size: null });
    h.terms[0].dataHandler?.('\x03');
    expect(inputs()).toEqual(['\x03']);
    expect(sent('remote:resize')).toEqual([]);
  });

  it('reports a resize back to the last echoed size while a newer report is outstanding', async () => {
    await renderPane();
    await emit(attached(true));
    h.fitTo = { cols: 100, rows: 30 };
    await emit({ type: 'remote:owner', viewId: 'v1', owner: { owner: 'you', name: null } });
    const resize = async (cols: number) => {
      h.fitTo = { cols, rows: 30 };
      await act(async () => {
        for (const cb of h.roCallbacks) cb();
      });
    };
    await resize(125);
    await resize(100);
    expect(sent('remote:resize').map((m) => m.type === 'remote:resize' && m.cols)).toEqual([
      125, 100,
    ]);
    await emit({
      type: 'remote:state',
      viewId: 'v1',
      state: 'live',
      since: null,
      size: { cols: 125, rows: 30 },
    });
    expect(h.terms[0].cols).toBe(100);
    await emit({
      type: 'remote:state',
      viewId: 'v1',
      state: 'live',
      since: null,
      size: { cols: 100, rows: 30 },
    });
    expect(h.terms[0].cols).toBe(100);
  });

  const online: NetworkState = {
    machineId: 'local',
    selfName: 'Local',
    listening: [],
    machines: [],
    pairing: null,
    pendingInvite: null,
    links: [
      {
        machineId: REMOTE.machineId,
        trust: 'own',
        name: 'bee',
        transport: 'ssh',
        state: 'up',
        editToken: 'test',
        linkId: 'link-a',
        since: '',
        revokedBy: null,
        addresses: [],
        capabilities: { messaging: true, monitor: true, drive: true },
        peerCapabilities: { messaging: true, monitor: true, drive: true },
        unsupported: [],
        fingerprint: '',
        lastActivity: null,
        snapshot: null,
      },
    ],
  };

  it('requests link state and reattaches after its server reconnects', async () => {
    await renderPane();
    await emit(attached(true));
    await emit({ type: 'server:state', state: { state: 'reconnecting' } });
    expect(host.querySelector('.remote-pane-note')?.textContent).toBe(
      MACHINES_STR.paneServerRestart,
    );
    expect(host.querySelector('[data-reconnect-machine]')).toBeNull();

    await emit({ type: 'server:state', state: { state: 'connected' } });
    expect(sent('network:get')).toHaveLength(1);
    await emit({ type: 'network:state', state: online });
    expect(sent('remote:attach')).toHaveLength(2);
    expect(h.terms[0].disposed).toBe(true);
  });

  it('does not start a second attach when the monitor snapshot follows the recovered pipe', async () => {
    await renderPane();
    await emit(attached(true));
    await emit({ type: 'server:state', state: { state: 'reconnecting' } });
    await updatePane({ offline: true });
    await emit({ type: 'server:state', state: { state: 'connected' } });
    await emit({ type: 'network:state', state: online });
    expect(sent('remote:attach')).toHaveLength(2);
    await updatePane({ offline: false });
    expect(sent('remote:attach')).toHaveLength(2);
  });

  it('retries once when the link returned during an attach that then fails', async () => {
    await renderPane();
    const pending = attachRequestId();
    await updatePane({ offline: true });
    await updatePane({ offline: false });
    expect(sent('remote:attach')).toHaveLength(1);

    await emit({
      type: 'remote:attached',
      requestId: pending,
      result: { ok: false, error: 'failed' },
    });
    expect(sent('remote:attach')).toHaveLength(2);
    const retry = h.posted.findLast((message) => message.type === 'remote:attach');
    if (retry?.type !== 'remote:attach') throw new Error('retry missing');
    await emit({
      type: 'remote:attached',
      requestId: retry.requestId,
      result: { ok: false, error: 'failed' },
    });
    expect(sent('remote:attach')).toHaveLength(2);
  });

  it('preserves the last screen of an ended pane after its server reconnects', async () => {
    await renderPane();
    await emit(attached(true));
    await emit({ type: 'remote:state', viewId: 'v1', state: 'exited', since: null, size: null });
    await updatePane({ peerExited: true });
    await emit({ type: 'server:state', state: { state: 'reconnecting' } });
    await emit({ type: 'server:state', state: { state: 'connected' } });
    await emit({ type: 'network:state', state: online });
    expect(sent('remote:attach')).toHaveLength(1);
    expect(h.terms[0].disposed).toBe(false);
    expect(h.terms[0].written.at(-1)).toContain(MACHINES_STR.processExited);
  });

  it('does not reattach when the pane has ended without a relay exit', async () => {
    await renderPane();
    await emit(attached(true));
    await updatePane({ ended: true });
    await emit({ type: 'server:state', state: { state: 'reconnecting' } });
    await emit({ type: 'server:state', state: { state: 'connected' } });
    await emit({ type: 'network:state', state: online });
    expect(sent('remote:attach')).toHaveLength(1);
    expect(h.terms[0].disposed).toBe(false);
    expect(h.terms[0].written).toContain('HELLO');
  });

  it('a first writable view refits when the serving server grants the grid', async () => {
    await renderPane();
    await emit(attached(true));
    await emit({ type: 'remote:owner', viewId: 'v1', owner: { owner: 'you', name: null } });
    expect(sent('remote:resize')).toEqual([
      expect.objectContaining({ viewId: 'v1', cols: 120, rows: 40, claim: false }),
    ]);
  });

  it('a held claim reports the proposal while leaving the live buffer at the shared grid', async () => {
    await renderPane();
    await emit(attached(true));
    await emit({ type: 'remote:owner', viewId: 'v1', owner: { owner: 'other', name: 'Mac' } });
    const term = h.terms[0];
    term.dataHandler?.('a');
    term.dataHandler?.('b');
    expect(sent('remote:resize')).toEqual([
      expect.objectContaining({ cols: 120, rows: 40, claim: true }),
    ]);
    expect(inputs()).toEqual(['a', 'b']);
    expect([term.cols, term.rows]).toEqual([100, 30]);
  });

  it('retries an unanswered claim after 1.5 seconds', async () => {
    await renderPane();
    await emit(attached(true));
    await emit({ type: 'remote:owner', viewId: 'v1', owner: { owner: 'other', name: 'Mac' } });
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10000);
    try {
      h.terms[0].dataHandler?.('a');
      clock.mockReturnValue(11499);
      h.terms[0].dataHandler?.('b');
      expect(sent('remote:resize')).toHaveLength(1);
      clock.mockReturnValue(11500);
      h.terms[0].dataHandler?.('c');
      expect(sent('remote:resize')).toHaveLength(2);
      expect(inputs()).toEqual(['a', 'b', 'c']);
    } finally {
      clock.mockRestore();
    }
  });

  it('accepts an unchanged legacy claim without waiting for a size echo', async () => {
    await renderPane();
    await emit(attached(true));
    h.fitTo = { cols: 100, rows: 30 };
    await act(async () => h.terms[0].dataHandler?.('a'));
    expect(sent('remote:resize')).toEqual([
      expect.objectContaining({ cols: 100, rows: 30, claim: true }),
    ]);
    expect(host.querySelector('.terminal-size-hint')).toBeNull();
  });

  it.each(['you', 'other'] as const)(
    'preserves the resync paint grid until ownership is %s',
    async (owner) => {
      await renderPane();
      h.fitTo = { cols: 100, rows: 30 };
      await emit(attached(true));
      await emit({ type: 'remote:owner', viewId: 'v1', owner: { owner: 'you', name: null } });
      await emit({
        type: 'remote:state',
        viewId: 'v1',
        state: 'resyncing',
        since: null,
        size: null,
      });
      h.fitTo = { cols: 120, rows: 35 };
      const live = {
        type: 'remote:state',
        viewId: 'v1',
        state: 'live',
        since: null,
        size: { cols: 200, rows: 30 },
      } as const;
      await emit(live);
      await act(async () => {
        for (const callback of h.roCallbacks) callback();
      });
      const term = h.terms[0];
      expect(term.cols).toBe(200);
      expect(sent('remote:resize')).toHaveLength(0);
      await emit({ type: 'remote:data', viewId: 'v1', data: 'recovery paint' });
      await emit({ type: 'remote:owner', viewId: 'v1', owner: { owner, name: null } });
      expect(term.written).toContain('recovery paint');
      expect(term.cols).toBe(200);
      expect(sent('remote:resize')).toHaveLength(0);
      await act(async () => {
        for (const complete of h.writeBarriers.splice(0)) complete();
      });
      if (owner === 'you') {
        expect(term.cols).toBe(120);
        expect(sent('remote:resize')).toEqual([
          expect.objectContaining({ cols: 120, rows: 35, claim: false }),
        ]);
      } else {
        expect(term.cols).toBe(200);
        expect(sent('remote:resize')).toHaveLength(0);
      }
    },
  );

  it('a minor-11 mirror owner refits on the first counted input after a layout change', async () => {
    await renderPane();
    await emit(attached(true));
    const term = h.terms[0];
    await act(async () => term.dataHandler?.('a'));
    await emit({
      type: 'remote:state',
      viewId: 'v1',
      state: 'live',
      since: null,
      size: { cols: 120, rows: 40 },
    });
    h.fitTo = { cols: 105, rows: 35 };
    await act(async () => {
      for (const callback of h.roCallbacks) callback();
      term.dataHandler?.('\x1b[I');
    });
    expect(sent('remote:resize')).toHaveLength(1);
    await act(async () => term.dataHandler?.('b'));
    expect(h.posted.slice(-2)).toEqual([
      {
        type: 'remote:resize',
        machineId: REMOTE.machineId,
        sessionId: REMOTE.sessionId,
        viewId: 'v1',
        claim: true,
        cols: 105,
        rows: 35,
      },
      { type: 'remote:input', machineId: REMOTE.machineId, sessionId: REMOTE.sessionId, data: 'b' },
    ]);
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

describe('clipboard on a Mac', () => {
  const writeText = vi.fn(async () => {});
  const mountAs = async (mac: boolean) => {
    h.mac = mac;
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await renderPane();
    await emit(attached(true));
    const textarea = host.querySelector('textarea');
    if (!textarea) throw new Error('Terminal input did not mount');
    return textarea;
  };
  const press = (el: Element, init: KeyboardEventInit) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  afterEach(() => {
    h.mac = false;
    writeText.mockClear();
    h.selectAll.mockClear();
    vi.unstubAllGlobals();
  });

  it('copies on Command+C and leaves Control+C to the shell', async () => {
    const textarea = await mountAs(true);
    expect(press(textarea, { key: 'c', ctrlKey: true })).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
    expect(press(textarea, { key: 'c', metaKey: true })).toBe(false);
    expect(writeText).toHaveBeenCalledExactlyOnceWith('picked text');
  });

  it('leaves the copy keys as they were elsewhere', async () => {
    const textarea = await mountAs(false);
    expect(press(textarea, { key: 'c', ctrlKey: true, shiftKey: true })).toBe(true);
    expect(press(textarea, { key: 'c', metaKey: true })).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
  });

  it.each([
    [true, 1],
    [false, 0],
  ])('serves Paste and Select All from the Edit menu (mac=%s)', async (mac, times) => {
    const textarea = await mountAs(mac);
    textarea.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
    textarea.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }));
    expect(h.pasteIntoTerminal).toHaveBeenCalledTimes(times);
    expect(h.selectAll).toHaveBeenCalledTimes(times);
  });
});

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

it('offers Reconnect when a stopped session is opened offline without a screen', async () => {
  await renderPane(true, { offline: true, peerExited: true, folder: '/remote/work' });
  expect(sent('remote:attach')).toHaveLength(0);
  expect(host.querySelector('[role=status]')?.textContent).toBe('bee is offline');
  expect(host.querySelector('[data-reconnect-machine]')).not.toBeNull();
  expect(host.textContent).toContain('/remote/work');
});

it('refits on an owner announcement even when this window already owns the grid', async () => {
  await renderPane();
  h.fitTo = { cols: 100, rows: 30 };
  await emit(attached(true));
  const owner = {
    type: 'remote:owner',
    viewId: 'v1',
    owner: { owner: 'you', name: null },
  } as const;
  await emit(owner);
  h.fitTo = { cols: 113, rows: 36 };
  await emit(owner);
  expect(sent('remote:resize')).toEqual([
    expect.objectContaining({ cols: 113, rows: 36, claim: false }),
  ]);
});

it.each(['typing', 'the size button'])('taking the size by %s sends one size', async (how) => {
  await renderPane();
  await emit(attached(true));
  await emit({ type: 'remote:owner', viewId: 'v1', owner: { owner: 'other', name: 'Bee' } });
  // The hint and the mirror's scrollbar space take room until React has drawn them away.
  const chrome = () => host.querySelector('.terminal-size-hint') !== null;
  h.measuredRows = () => {
    const hint = host.querySelector<HTMLElement>('.terminal-size-hint');
    return hint && hint.style.display !== 'none' ? 38 : 40;
  };
  expect(chrome()).toBe(true);
  if (how === 'typing') await act(async () => h.terms[0].dataHandler?.('a'));
  else
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.terminal-size-hint button')?.click(),
    );
  const size = { cols: 120, rows: 40 };
  await emit({ type: 'remote:state', viewId: 'v1', state: 'live', since: null, size });
  await emit({ type: 'remote:owner', viewId: 'v1', owner: { owner: 'you', name: null } });
  expect(chrome()).toBe(false);
  expect(sent('remote:resize')).toEqual([expect.objectContaining({ ...size, claim: true })]);
  expect([h.terms[0].cols, h.terms[0].rows]).toEqual([120, 40]);
});

it('given the size while mirroring, fits once the hint is gone', async () => {
  await renderPane();
  await emit(attached(true));
  h.measuredRows = () => (host.querySelector('.terminal-size-hint') ? 38 : 40);
  await emit({ type: 'remote:owner', viewId: 'v1', owner: { owner: 'you', name: null } });
  expect(sent('remote:resize')).toEqual([
    expect.objectContaining({ cols: 120, rows: 40, claim: false }),
  ]);
});

it('a pane resized during a resync ends at its new size, sent once', async () => {
  await renderPane();
  h.fitTo = { cols: 100, rows: 30 };
  await emit(attached(true));
  const you = { type: 'remote:owner', viewId: 'v1', owner: { owner: 'you', name: null } } as const;
  await emit(you);
  h.posted.length = 0;
  await emit({ type: 'remote:state', viewId: 'v1', state: 'resyncing', since: null, size: null });
  h.fitTo = { cols: 113, rows: 36 };
  const size = { cols: 100, rows: 30 };
  await emit({ type: 'remote:state', viewId: 'v1', state: 'live', since: null, size });
  await emit(you);
  await act(async () => h.writeBarriers.shift()?.());
  expect(sent('remote:resize')).toEqual([
    expect.objectContaining({ cols: 113, rows: 36, claim: false }),
  ]);
  expect([h.terms[0].cols, h.terms[0].rows]).toEqual([113, 36]);
});

it('a legacy owner proposes its current layout after resync without a resize event', async () => {
  await renderPane();
  h.fitTo = { cols: 100, rows: 30 };
  await emit(attached());
  const term = h.terms[0];
  await act(async () => term.dataHandler?.('a'));
  await emit({ type: 'remote:state', viewId: 'v1', state: 'resyncing', since: null, size: null });
  await emit({
    type: 'remote:state',
    viewId: 'v1',
    state: 'live',
    since: null,
    size: { cols: 100, rows: 30 },
  });
  await emit({ type: 'remote:data', viewId: 'v1', data: 'fresh' });
  h.fitTo = { cols: 113, rows: 36 };
  await act(async () => term.dataHandler?.('b'));
  expect(h.posted.slice(-2)).toEqual([
    expect.objectContaining({ type: 'remote:resize', cols: 113, rows: 36, claim: true }),
    expect.objectContaining({ type: 'remote:input', data: 'b' }),
  ]);
});

it('an old paint callback cannot reconnect the grid during a newer resync', async () => {
  await renderPane();
  h.fitTo = { cols: 100, rows: 30 };
  await emit(attached());
  const owner = {
    type: 'remote:owner',
    viewId: 'v1',
    owner: { owner: 'you', name: null },
  } as const;
  const resync = {
    type: 'remote:state',
    viewId: 'v1',
    state: 'resyncing',
    since: null,
    size: null,
  } as const;
  const live = (cols: number): HostToWebview => ({
    type: 'remote:state',
    viewId: 'v1',
    state: 'live',
    since: null,
    size: { cols, rows: 30 },
  });
  await emit(owner);
  await emit(resync);
  await emit(live(200));
  await emit({ type: 'remote:data', viewId: 'v1', data: 'first paint' });
  await emit(owner);
  const finishOldPaint = h.writeBarriers.shift();
  expect(finishOldPaint).toBeTypeOf('function');
  await emit(resync);
  await emit(live(240));
  h.fitTo = { cols: 113, rows: 36 };
  await act(async () => finishOldPaint?.());
  expect(h.terms[0].cols).toBe(240);
  expect(sent('remote:resize')).toEqual([]);
});
