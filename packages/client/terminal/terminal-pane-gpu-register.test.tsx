// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HostToWebview, ServerUiState, WebviewToHost } from '../../workspace/protocol';
import { installTransport, networkEvents } from '../bridge';
import { untilSaid } from '../loading/said.testing';
import { showInTerminal } from './terminal-bus';
import { TerminalPane } from './terminal-pane';

const gpu = vi.hoisted(() => {
  const state = {
    registered: 0,
    unregistered: 0,
    initThrew: false,
    throwInit: true,
    calls: [] as string[],
    posted: [] as WebviewToHost[],
    listeners: new Set<(message: HostToWebview) => void>(),
    replayWrites: [] as (() => void)[],
    written: [] as string[],
    resizeCallbacks: [] as (() => void)[],
    term: null as {
      cols: number;
      rows: number;
      resize(cols: number, rows: number): void;
      _core: { _writeBuffer: { _innerWrite(): void } };
    } | null,
    input: null as ((data: string) => void) | null,
    fontRefresh: undefined as (() => void) | undefined,
    fitCols: 100,
    measureHint: false,
    linkProviders: 0,
    /** Rows of the normal buffer; none unless a test sets them. */
    rows: [] as string[],
    selected: [] as number[][],
  };
  return {
    state,
    terminalGpu: {
      register: (
        _term: unknown,
        onFont: (() => void) | undefined,
        opts?: { visible?: boolean },
      ) => {
        state.fontRefresh = onFont;
        state.registered++;
        state.calls.push(`register:${opts?.visible}`);
        return () => {
          state.unregistered++;
        };
      },
      reportLoss: () => {},
      hasAddon: () => false,
      setVisible: (_term: unknown, v: boolean) => {
        state.calls.push(`visible:${v}`);
      },
    },
  };
});
vi.mock('./terminal-gpu', () => ({ terminalGpu: gpu.terminalGpu }));
vi.mock('../loading/arrival', () => ({
  createPlace: () => ({ remove() {} }),
}));
vi.mock('../bridge', async (original) => {
  const bridge = await original<typeof import('../bridge')>();
  return {
    ...bridge,
    // A copy would keep the value from before a transport was installed.
    get isHosted() {
      return bridge.isHosted;
    },
    post: (m: WebviewToHost) => gpu.state.posted.push(m),
    subscribe: (listener: (m: HostToWebview) => void) => {
      gpu.state.listeners.add(listener);
      return () => gpu.state.listeners.delete(listener);
    },
  };
});

const rowOf = (text: string) => ({
  isWrapped: false,
  length: text.length,
  translateToString: () => text,
  getCell: (x: number) => ({ getChars: () => text[x], getWidth: () => 1 }),
});

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    element: HTMLElement | undefined;
    textarea: HTMLTextAreaElement | undefined;
    options: Record<string, unknown> = {};
    cols = 80;
    rows = 24;
    modes = { bracketedPasteMode: false };
    _core = {
      _writeBuffer: {
        _innerWrite() {
          throw new TypeError('a line is missing');
        },
      },
    };
    parser = {
      registerCsiHandler: () => ({ dispose() {} }),
      registerOscHandler: () => ({ dispose() {} }),
      registerDcsHandler: () => ({ dispose() {} }),
      registerEscHandler: () => ({ dispose() {} }),
    };
    unicode = { activeVersion: '6' };
    loadAddon() {}
    registerLinkProvider() {
      gpu.state.linkProviders++;
      return { dispose() {} };
    }
    open(parent: HTMLElement) {
      this.element = document.createElement('div');
      const screen = document.createElement('div');
      screen.className = 'xterm-screen';
      this.textarea = document.createElement('textarea');
      this.element.append(screen, this.textarea);
      parent.appendChild(this.element);
    }
    attachCustomWheelEventHandler() {
      if (!gpu.state.throwInit) return;
      gpu.state.initThrew = true;
      throw new Error('init failed after the renderer was chosen');
    }
    resize(cols: number, rows: number) {
      this.cols = cols;
      this.rows = rows;
    }
    onData(listener: (data: string) => void) {
      gpu.state.input = listener;
      return { dispose() {} };
    }
    write(data: string, done?: () => void) {
      gpu.state.written.push(data);
      if (done) gpu.state.replayWrites.push(done);
    }
    onWriteParsed() {
      return { dispose() {} };
    }
    select(...cells: number[]) {
      gpu.state.selected.push(cells);
    }
    clear() {}
    hasSelection() {
      return false;
    }
    getSelection() {
      return '';
    }
    dispose() {}
    // Anything else the pane wires up is a no-op subscription (only reached with throwInit off).
    constructor() {
      gpu.state.term = this;
      // biome-ignore lint/correctness/noConstructorReturn: a permissive fake of the xterm surface.
      return new Proxy(this, {
        get: (t, k) =>
          k in t
            ? (t as Record<string | symbol, unknown>)[k]
            : k === 'buffer'
              ? {
                  active: { viewportY: 0, baseY: 0, type: 'normal', getLine: () => undefined },
                  normal: {
                    length: gpu.state.rows.length,
                    getLine: (y: number) =>
                      y < gpu.state.rows.length ? rowOf(gpu.state.rows[y]) : undefined,
                  },
                }
              : () => ({ dispose() {} }),
      });
    }
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    proposeDimensions() {
      const hint = document.querySelector<HTMLElement>('.terminal-size-hint');
      return {
        cols: gpu.state.fitCols,
        rows: gpu.state.measureHint && hint && hint.style.display !== 'none' ? 38 : 40,
      };
    }
    fit() {
      const size = this.proposeDimensions();
      gpu.state.term?.resize(size.cols, size.rows);
    }
  },
}));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class {} }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('../settings/settings', () => ({
  useSettings: () => ({
    settings: { terminalFontSize: 13, fontMono: '', shortcuts: {} },
    update: () => {},
  }),
}));

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
});

describe('TerminalPane GPU registration', () => {
  it('never holds a WebGL slot for a terminal whose init threw', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    root = r;
    await act(async () =>
      r.render(
        <TerminalPane sessionId="s1" rootsSig="" visible serverState={{ state: 'connected' }} />,
      ),
    );
    await act(async () => r.unmount());
    root = null;
    expect(gpu.state.initThrew).toBe(true);
    expect(gpu.state.registered).toBe(gpu.state.unregistered);
    host.remove();
  });

  it('pauses terminal input behind a reconnecting overlay', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    root = r;
    await act(async () =>
      r.render(
        <TerminalPane sessionId="s1" rootsSig="" visible serverState={{ state: 'reconnecting' }} />,
      ),
    );
    expect(host.textContent).toContain('Reconnecting — input paused');
    expect(host.querySelector('[role="status"]')).not.toBeNull();
    host.remove();
  });

  it('a terminal on another machine follows its own channel, not the service here', async () => {
    gpu.state.throwInit = false;
    const id = 'machine:00000000-0000-4000-8000-000000000010:s9';
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    root = r;
    await act(async () =>
      r.render(
        <TerminalPane
          sessionId={id}
          rootsSig=""
          visible
          serverState={{ state: 'stopped', reason: 'x', logPath: '/l' }}
        />,
      ),
    );
    const said = () => host.querySelector('.term-paused')?.textContent ?? null;
    const tell = (event: Parameters<typeof networkEvents.terminal>[1], to = id) =>
      act(async () => networkEvents.terminal(to, event));
    const snapshot = { t: 'snapshot', data: '', cols: 80, rows: 24 } as const;
    const connecting = () => host.querySelector('.terminal-water [role="status"]') !== null;
    expect(said()).toBeNull();
    expect(connecting()).toBe(true);
    await untilSaid('Connecting…');
    await tell({ t: 'refused', error: 'machine_offline' });
    expect(said()).toBe('Reconnecting — input paused');
    expect(connecting()).toBe(false);
    await tell(snapshot);
    await act(async () => {
      for (const listener of gpu.state.listeners) {
        listener({ type: 'term:data', sessionId: id, data: '', replay: [{ length: 0 }] });
      }
    });
    expect(said()).toBeNull();
    expect(connecting()).toBe(false);
    await tell({ t: 'refused', error: 'controlled_by_other' });
    await tell({ t: 'refused', error: 'machine_offline' }, 'another');
    expect(said()).toBeNull();
    await tell({ t: 'refused', error: 'machine_offline' });
    expect(said()).toBe('Reconnecting — input paused');
    await tell(snapshot);
    expect(said()).toBeNull();
    await tell({ t: 'refused', error: 'timeout' });
    expect(said()).toBe('The machine took too long to respond');
    host.remove();
  });

  it('says it is connecting until the service was first there, and reconnecting after', async () => {
    gpu.state.throwInit = false;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    root = r;
    const show = (state: 'connecting' | 'connected') =>
      act(async () =>
        r.render(<TerminalPane sessionId="s1" rootsSig="" visible serverState={{ state }} />),
      );
    await show('connecting');
    await untilSaid('Connecting…');
    expect(host.textContent).not.toContain('input paused');
    await show('connected');
    expect(host.querySelector('.terminal-water')).not.toBeNull();
    await act(async () => {
      for (const listener of gpu.state.listeners) {
        listener({ type: 'term:data', sessionId: 's1', data: 'first output' });
      }
    });
    expect(gpu.state.written.filter(Boolean).at(-1)).toBe('first output');
    expect(host.textContent).not.toContain('Connecting…');
    // A restart of the service says 'connecting' again.
    await show('connecting');
    expect(host.textContent).toContain('Reconnecting — input paused');
    expect(host.querySelector('.terminal-water')).toBeNull();
    host.remove();
  });

  it('says the service is down, not reconnecting, when it has stopped', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    root = r;
    await act(async () =>
      r.render(
        <TerminalPane
          sessionId="s1"
          rootsSig=""
          visible
          serverState={{ state: 'stopped', reason: 'x', logPath: '/l' }}
        />,
      ),
    );
    expect(host.textContent).toContain("Input paused — background service isn't running");
    expect(host.textContent).not.toContain('Reconnecting');
    expect(host.querySelector('.terminal-water')).toBeNull();
    host.remove();
  });

  it('keeps water off hidden and exited panes even while their service is connecting', async () => {
    gpu.state.throwInit = false;
    const host = document.body.appendChild(document.createElement('div'));
    const r = createRoot(host);
    root = r;
    await act(async () =>
      r.render(
        <>
          <TerminalPane sessionId="s1" rootsSig="" visible serverState={{ state: 'connecting' }} />
          <TerminalPane
            sessionId="s2"
            rootsSig=""
            visible={false}
            serverState={{ state: 'connecting' }}
          />
          <TerminalPane
            sessionId="s3"
            rootsSig=""
            visible
            exited
            serverState={{ state: 'connecting' }}
          />
        </>,
      ),
    );
    expect(host.querySelectorAll('.terminal-water')).toHaveLength(1);
    await act(async () => {
      for (const listener of gpu.state.listeners) {
        listener({ type: 'term:exit', sessionId: 's1', code: 0 });
      }
    });
    expect(host.querySelectorAll('.terminal-water')).toHaveLength(0);
  });

  it.each([true, false])('settles an attach without output (attached: %s)', async (attached) => {
    gpu.state.throwInit = false;
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    const r = root;
    await act(async () =>
      r.render(
        <TerminalPane sessionId="s1" rootsSig="" visible serverState={{ state: 'connected' }} />,
      ),
    );
    expect(host.querySelector('.terminal-water')).not.toBeNull();
    await act(async () => {
      for (const listener of gpu.state.listeners) {
        listener({ type: 'term:attach-complete', sessionId: 's1', attached });
      }
    });
    expect(host.querySelector('.terminal-water')).toBeNull();
    host.remove();
  });
});

// Memory audit 2026-11-03 (mem-terminals #2): a hidden pane holds no WebGL context.
describe('TerminalPane WebGL follows visibility', () => {
  const render = async (r: Root, visible: boolean) =>
    act(async () =>
      r.render(
        <TerminalPane
          sessionId="s1"
          rootsSig=""
          visible={visible}
          serverState={{ state: 'connected' }}
        />,
      ),
    );

  it('registers a hidden pane without WebGL, attaches on show and releases on hide', async () => {
    gpu.state.throwInit = false;
    gpu.state.calls = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    root = r;
    try {
      await render(r, false);
      expect(gpu.state.calls).toEqual(['register:false']);
      await render(r, true);
      await render(r, false);
      expect(gpu.state.calls).toEqual(['register:false', 'visible:true', 'visible:false']);
    } finally {
      gpu.state.throwInit = true;
      vi.unstubAllGlobals();
      host.remove();
    }
  });

  // terminal-local-font regression: the DOM and WebGL renderers size the cell differently, so an
  // attach after the show's fit leaves the cols fitted to the wrong cell (and resizes the PTY twice).
  it('attaches WebGL in the commit that shows the pane, before its first fit', async () => {
    gpu.state.throwInit = false;
    gpu.state.calls = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    // A real observer reports a display:none pane as not intersecting, and reports it shown only
    // after the frame that first paints it.
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {}
        observe() {
          this.cb([{ isIntersecting: false }]);
        }
        disconnect() {}
      },
    );
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    root = r;
    try {
      await render(r, false);
      await render(r, true);
      expect(gpu.state.calls).toEqual(['register:false', 'visible:true']);
    } finally {
      gpu.state.throwInit = true;
      vi.unstubAllGlobals();
      host.remove();
    }
  });
});

describe('TerminalPane sizing wiring', () => {
  const id = 's1';
  const mirror = { owner: 'other', name: 'Mac' } as const;
  const owner = { owner: 'you', name: null } as const;
  const unowned = { owner: 'none', name: null } as const;
  const posts = () => gpu.state.posted.filter((m) => m.type === 'term:resize');
  const sync = async (cols: number) =>
    act(async () => {
      gpu.state.fitCols = cols;
      for (const callback of gpu.state.resizeCallbacks) callback();
    });
  const announce = async (
    cols: number,
    rows: number,
    sizeOwner = owner as typeof mirror | typeof owner | typeof unowned,
  ) => {
    await act(async () => {
      for (const callback of gpu.state.listeners)
        callback({ type: 'term:size', sessionId: id, size: { cols, rows }, owner: sizeOwner });
    });
  };

  async function mount(
    state: ServerUiState = { state: 'connected' },
    visible = true,
    sessionId = id,
  ) {
    gpu.state.throwInit = false;
    gpu.state.posted.length = 0;
    gpu.state.resizeCallbacks.length = 0;
    gpu.state.replayWrites.length = 0;
    gpu.state.fitCols = 100;
    gpu.state.measureHint = true;
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(640);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          gpu.state.resizeCallbacks.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    const host = document.body.appendChild(document.createElement('div'));
    const r = createRoot(host);
    root = r;
    const render = (serverState: ServerUiState) =>
      act(async () =>
        r.render(
          <TerminalPane
            sessionId={sessionId}
            rootsSig=""
            visible={visible}
            serverState={serverState}
          />,
        ),
      );
    await render(state);
    return {
      render,
      async close() {
        await act(async () => r.unmount());
        root = null;
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        gpu.state.throwInit = true;
        gpu.state.measureHint = false;
        host.remove();
      },
    };
  }

  it('detaches its document font error listener when the pane closes', async () => {
    const fonts = Object.assign(new EventTarget(), { status: 'loaded' });
    const add = vi.spyOn(fonts, 'addEventListener');
    const remove = vi.spyOn(fonts, 'removeEventListener');
    const original = Object.getOwnPropertyDescriptor(document, 'fonts');
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    try {
      const h = await mount();
      await h.close();
      const listener = add.mock.calls.find(([type]) => type === 'loadingerror')?.[1];
      expect(listener).toBeTypeOf('function');
      expect(remove).toHaveBeenCalledWith('loadingerror', listener);
    } finally {
      if (original) Object.defineProperty(document, 'fonts', original);
      else Reflect.deleteProperty(document, 'fonts');
    }
  });

  it('does not start a hidden terminal on a font refresh', async () => {
    const h = await mount({ state: 'connected' }, false);
    try {
      expect(gpu.state.fontRefresh).toBeTypeOf('function');
      await act(async () => gpu.state.fontRefresh?.());
      expect(gpu.state.posted.filter((m) => m.type === 'term:start')).toEqual([]);
    } finally {
      await h.close();
    }
  });

  // terminal-local-font on Windows: a throttled window draws once a second, so a fit that waits for
  // the next frame leaves the terminal at 80x24, and its program unattached, for that second.
  it('a restored terminal starts in the layout that shows it, not a frame later', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private report: (entries: { isIntersecting: boolean }[]) => void) {}
        observe() {
          this.report([{ isIntersecting: false }]);
        }
        disconnect() {}
      },
    );
    const h = await mount({ state: 'reconnecting' });
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(0);
    try {
      await h.render({ state: 'connected' });
      expect(gpu.state.posted.some((m) => m.type === 'term:start')).toBe(false);
      width.mockReturnValue(800);
      await sync(109);
      expect(gpu.state.term).toMatchObject({ cols: 109, rows: 40 });
      expect(gpu.state.posted.filter((m) => m.type === 'term:start')).toEqual([
        expect.objectContaining({ sessionId: id, cols: 109, rows: 40 }),
      ]);
    } finally {
      await h.close();
    }
  });

  it('a terminal that broke is started again, and its program is not told that it closed', async () => {
    const h = await mount();
    const told = (type: string) => gpu.state.posted.filter((m) => m.type === type).length;
    try {
      const first = gpu.state.term;
      expect(told('term:start')).toBe(1);
      await act(async () => {
        first?._core._writeBuffer._innerWrite();
        await new Promise((done) => setTimeout(done, 20));
      });
      expect(gpu.state.term).not.toBe(first);
      // A plain start would launch a program that ended just as its terminal broke.
      expect(
        gpu.state.posted.flatMap((m) => (m.type === 'term:start' ? [m.mode ?? 'run'] : [])),
      ).toEqual(['run', 'view']);
      expect(told('term:dispose')).toBe(0);
    } finally {
      await h.close();
    }
    expect(told('term:dispose')).toBe(1);
  });

  it('one that breaks while hidden and closes before it is shown still says that it closed', async () => {
    const h = await mount();
    const told = (type: string) => gpu.state.posted.filter((m) => m.type === type).length;
    try {
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(0);
      await act(async () => {
        gpu.state.term?._core._writeBuffer._innerWrite();
        await new Promise((done) => setTimeout(done, 20));
      });
      expect(told('term:start')).toBe(1);
    } finally {
      await h.close();
    }
    expect(told('term:dispose')).toBe(1);
  });

  it('nothing is kept for a broken terminal, and the next one shows all of it once', async () => {
    const h = await mount();
    const send = (data: string, replay?: { length: number }[]) =>
      act(async () => {
        for (const callback of gpu.state.listeners)
          callback({ type: 'term:data', sessionId: id, data, ...(replay && { replay }) });
      });
    try {
      gpu.state.written.length = 0;
      await act(async () => {
        gpu.state.term?._core._writeBuffer._innerWrite();
        for (const callback of gpu.state.listeners)
          callback({ type: 'term:data', sessionId: id, data: 'late' });
        expect(gpu.state.written).toEqual([]);
        await new Promise((done) => setTimeout(done, 20));
      });
      await send('on its way');
      await send('all', [{ length: 3 }]);
      await send(' and more', [{ length: 9 }]);
      expect(gpu.state.written.filter(Boolean).join('|')).toMatch(
        // biome-ignore lint/suspicious/noControlCharactersInRegex: the reset is what is looked for.
        /^on its way\|\x1bc\|(?!.*\x1bc).*all.* and more/s,
      );
    } finally {
      await h.close();
    }
  });

  it('shows that it loads while a terminal that breaks again and again waits', async () => {
    const h = await mount();
    const loads = () => document.querySelector('.term-reopens [aria-busy="true"]') !== null;
    const breaks = (ms: number) =>
      act(async () => {
        gpu.state.term?._core._writeBuffer._innerWrite();
        await vi.advanceTimersByTimeAsync(ms);
      });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await breaks(1);
      expect(loads()).toBe(false);
      const second = gpu.state.term;
      await breaks(500);
      expect(loads()).toBe(true);
      expect(gpu.state.term).toBe(second);
      await act(async () => vi.advanceTimersByTimeAsync(600));
      expect(loads()).toBe(false);
      expect(gpu.state.term).not.toBe(second);
    } finally {
      vi.useRealTimers();
      await h.close();
    }
  });

  it('a terminal on another machine starts without the service here', async () => {
    const h = await mount(
      { state: 'reconnecting' },
      true,
      'machine:00000000-0000-4000-8000-000000000010:s9',
    );
    try {
      expect(gpu.state.posted.filter((m) => m.type === 'term:start')).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  it('starts on the connected prop even if the bridge event already passed', async () => {
    const h = await mount({ state: 'reconnecting' });
    try {
      expect(gpu.state.posted.some((m) => m.type === 'term:start')).toBe(false);
      await h.render({ state: 'connected' });
      expect(gpu.state.posted.filter((m) => m.type === 'term:start')).toEqual([
        expect.objectContaining({ sessionId: id, cols: 100, rows: 40 }),
      ]);
    } finally {
      await h.close();
    }
  });

  it.each([
    [unowned, 100, 38],
    [mirror, 80, 24],
  ])('attaches with an early size announcement from $owner', async (sizeOwner, cols, rows) => {
    const h = await mount({ state: 'reconnecting' });
    try {
      await announce(80, 24, sizeOwner);
      expect(gpu.state.posted.some((m) => m.type === 'term:start')).toBe(false);
      await h.render({ state: 'connected' });
      expect(gpu.state.posted.filter((m) => m.type === 'term:start')).toEqual([
        expect.objectContaining({ sessionId: id, cols, rows }),
      ]);
      expect(posts()).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it('typing from a mirror sends one full-size claim and keeps the old buffer until the echo', async () => {
    const h = await mount();
    try {
      await announce(75, 28, mirror);
      await act(async () => gpu.state.input?.('b'));
      expect(posts()).toEqual([
        { type: 'term:resize', sessionId: id, cols: 100, rows: 40, claim: true },
      ]);
      expect(gpu.state.term).toMatchObject({ cols: 75, rows: 28 });
      await announce(100, 40);
      await sync(100);
      expect(posts()).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  it('does not rewind after a delayed own resize acknowledgement', async () => {
    const h = await mount();
    try {
      await sync(125);
      await sync(120);
      await announce(125, 40);
      expect(gpu.state.term?.cols).toBe(120);
      expect(posts().map((m) => m.cols)).toEqual([125, 120]);
    } finally {
      await h.close();
    }
  });

  it('the host acknowledgement updates the real pane sizing gate', async () => {
    const h = await mount();
    try {
      await announce(80, 26, mirror);
      await announce(80, 26);
      await sync(100);
      expect(posts()).toEqual([{ type: 'term:resize', sessionId: id, cols: 100, rows: 40 }]);
    } finally {
      await h.close();
    }
  });

  it('fits after replay if layout changed while the host grid was held', async () => {
    const h = await mount();
    try {
      await act(async () => {
        for (const callback of gpu.state.listeners)
          callback({ type: 'term:data', sessionId: id, data: 'old', replay: [{ length: 3 }] });
      });
      await sync(125);
      await announce(90, 30);
      expect(posts()).toEqual([]);
      await act(async () => {
        // As xterm does: what a callback writes is drawn too.
        while (gpu.state.replayWrites.length) gpu.state.replayWrites.shift()?.();
      });
      expect(posts()).toEqual([{ type: 'term:resize', sessionId: id, cols: 125, rows: 40 }]);
    } finally {
      await h.close();
    }
  });
});

describe('TerminalPane showing a search hit', () => {
  async function shown(sessionId: string, text: string) {
    gpu.state.throwInit = false;
    gpu.state.rows = ['first', 'a needle'];
    gpu.state.selected = [];
    gpu.state.replayWrites.length = 0;
    vi.useFakeTimers();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const host = document.body.appendChild(document.createElement('div'));
    const r = createRoot(host);
    root = r;
    const step = (run: () => void) =>
      act(async () => {
        run();
        // As xterm does: what a callback writes is drawn too.
        while (gpu.state.replayWrites.length) gpu.state.replayWrites.shift()?.();
      });
    // Asked for before the terminal is there.
    showInTerminal(sessionId, { term: 'needle', text, sameBelow: 0 });
    await step(() =>
      r.render(
        <TerminalPane
          sessionId={sessionId}
          rootsSig=""
          visible
          serverState={{ state: 'connected' }}
        />,
      ),
    );
    const bar = () => host.querySelector<HTMLInputElement>('.term-find__input');
    await step(() => {
      for (const listener of gpu.state.listeners)
        listener({ type: 'term:data', sessionId, data: 'x', replay: [{ length: 1 }] });
    });
    expect(bar()).toBeNull();
    await step(() => vi.advanceTimersByTime(400));
    return {
      host,
      bar,
      async close() {
        await act(async () => r.unmount());
        root = null;
        gpu.state.rows = [];
        gpu.state.throwInit = true;
        vi.useRealTimers();
        vi.unstubAllGlobals();
        host.remove();
      },
    };
  }

  it('opens the find bar with the match selected, once the history is there', async () => {
    const h = await shown('hit-1', 'a needle');
    expect(h.bar()?.value).toBe('needle');
    expect(gpu.state.selected).toEqual([[2, 1, 6]]);
    expect(h.host.textContent).not.toContain('Line not found');
    await h.close();
  });

  it('tells the machine once when the terminal is cleared', async () => {
    const h = await shown('cleared-1', 'a needle');
    gpu.state.posted.length = 0;
    await act(async () => {
      h.host
        .querySelector('.xterm-screen')
        ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const clear = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
      item.textContent?.startsWith('Clear'),
    );
    await act(async () => clear?.click());
    expect(gpu.state.posted.filter((m) => m.type === 'term:cleared')).toEqual([
      { type: 'term:cleared', sessionId: 'cleared-1' },
    ]);
    await h.close();
  });

  it('says that the line is not there, and selects nothing', async () => {
    const h = await shown('hit-2', 'an older needle');
    expect(h.bar()?.value).toBe('needle');
    expect(gpu.state.selected).toEqual([]);
    expect(h.host.textContent).toContain('Line not found');
    await h.close();
  });
});

// The fake preview shell has no files to resolve against; a browser that reached an engine does.
describe('TerminalPane links', () => {
  it('finds links in plain text wherever there is a host, a browser included', async () => {
    gpu.state.throwInit = false;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const show = async () => {
      gpu.state.linkProviders = 0;
      const host = document.body.appendChild(document.createElement('div'));
      const r = createRoot(host);
      await act(async () =>
        r.render(
          <TerminalPane sessionId="s1" rootsSig="" visible serverState={{ state: 'connected' }} />,
        ),
      );
      await act(async () => r.unmount());
      host.remove();
      return gpu.state.linkProviders;
    };
    try {
      expect(await show()).toBe(0);
      const uninstall = installTransport({
        subscribe: () => () => {},
        post: () => {},
      } as unknown as Parameters<typeof installTransport>[0]);
      try {
        expect(await show()).toBe(1);
      } finally {
        uninstall();
      }
    } finally {
      gpu.state.throwInit = true;
      vi.unstubAllGlobals();
    }
  });
});
