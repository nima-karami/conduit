// @vitest-environment jsdom
import type { HostToWebview } from '@conduit/workspace/protocol';
import { describe, expect, it, vi } from 'vitest';
import {
  getTerminalBusVersion,
  handOverHit,
  hasLiveTerminal,
  hasRegisteredTerminal,
  notifyTerminalBus,
  openDetectedLinkIn,
  pasteToTerminal,
  registerTerminal,
  requestTerminalFocus,
  selectionInTerminal,
  shouldFocusActiveTerminal,
  showInTerminal,
  subscribeTerminalBus,
} from './terminal-bus';

// Minimal Element stand-ins: shouldFocusActiveTerminal delegates to isTypingEntry, which only
// touches classList/tagName/isContentEditable/closest (no real DOM needed in the node env).
const el = (opts: {
  tag?: string;
  cls?: string;
  contentEditable?: boolean;
  inMonaco?: boolean;
}): Element =>
  ({
    tagName: opts.tag ?? 'DIV',
    classList: { contains: (c: string) => c === opts.cls },
    isContentEditable: opts.contentEditable ?? false,
    closest: (sel: string) => (opts.inMonaco && sel === '.monaco-editor' ? ({} as Element) : null),
  }) as unknown as Element;

let emit: (message: HostToWebview, machine?: string | null) => void = () => {};
vi.mock('../bridge', () => ({
  subscribe: (listener: typeof emit) => {
    emit = listener;
    return () => {};
  },
}));

describe('terminal registry', () => {
  it('reports no live terminal for an unknown session', () => {
    expect(hasLiveTerminal('nope')).toBe(false);
    expect(pasteToTerminal('nope', 'hi')).toBe(false);
  });

  it('routes focus and paste to the registered session only', () => {
    const a = {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => true,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    };
    const b = {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => true,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    };
    const offA = registerTerminal('s1', a);
    const offB = registerTerminal('s2', b);

    requestTerminalFocus('s2');
    expect(a.focus).not.toHaveBeenCalled();
    expect(b.focus).toHaveBeenCalledTimes(1);

    expect(pasteToTerminal('s1', 'text')).toBe(true);
    expect(a.paste).toHaveBeenCalledWith('text');
    expect(b.paste).not.toHaveBeenCalled();

    offA();
    offB();
  });

  it('is no longer live after unmount, and a stale unregister cannot evict the remount', () => {
    const first = {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => true,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    };
    const off = registerTerminal('s1', first);
    expect(hasLiveTerminal('s1')).toBe(true);

    // A remount registers BEFORE React runs the old instance's cleanup.
    const second = {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => true,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    };
    const off2 = registerTerminal('s1', second);
    off(); // the stale cleanup
    expect(hasLiveTerminal('s1')).toBe(true);
    pasteToTerminal('s1', 'x');
    expect(second.paste).toHaveBeenCalledWith('x');
    expect(first.paste).not.toHaveBeenCalled();

    off2();
    expect(hasLiveTerminal('s1')).toBe(false);
  });

  it('focusing an unknown session is a silent no-op', () => {
    expect(() => requestTerminalFocus('gone')).not.toThrow();
  });

  it('bumps its version on register and on unregister, so a reader can re-render', () => {
    const seen: number[] = [];
    const off = subscribeTerminalBus(() => seen.push(getTerminalBusVersion()));
    const stop = registerTerminal('s1', {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => true,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    });
    stop();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBeGreaterThan(seen[0]);
    off();
  });

  it('does not bump for a stale unregister that evicts nothing', () => {
    const first = {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => true,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    };
    const off = registerTerminal('s1', first);
    const off2 = registerTerminal('s1', {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => true,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    });
    const before = getTerminalBusVersion();
    off();
    expect(getTerminalBusVersion()).toBe(before);
    off2();
  });

  it('refuses a session whose program has NOT turned bracketed paste on', () => {
    // The hazard: xterm's paste() only wraps in ESC[200~ when the foreground program set DECSET
    // 2004. At a bare shell prompt a multi-line handoff would be executed line by line, so such a
    // terminal must read as "not live" and the caller must fall back to the clipboard.
    const bare = {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => false,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    };
    const off = registerTerminal('s1', bare);
    expect(hasLiveTerminal('s1')).toBe(false);
    expect(pasteToTerminal('s1', ['one', 'two'].join('\n'))).toBe(false);
    expect(bare.paste).not.toHaveBeenCalled();
    off();
  });

  it('re-checks the mode at delivery, not only at render', () => {
    let bracketed = true;
    const api = {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => bracketed,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    };
    const off = registerTerminal('s1', api);
    expect(hasLiveTerminal('s1')).toBe(true);
    // The user drops out of the agent TUI between the button rendering and the click.
    bracketed = false;
    expect(pasteToTerminal('s1', ['one', 'two'].join('\n'))).toBe(false);
    expect(api.paste).not.toHaveBeenCalled();
    off();
  });

  it('does not record a refused attempt on the harness spy', () => {
    const spy: Array<{ sessionId: string; text: string }> = [];
    (window as unknown as { __conduitPasteSpy?: unknown }).__conduitPasteSpy = spy;
    const off = registerTerminal('s1', {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => false,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    });
    pasteToTerminal('s1', 'payload');
    pasteToTerminal('unknown-session', 'payload');
    expect(spy).toEqual([]);
    off();
    (window as unknown as { __conduitPasteSpy?: unknown }).__conduitPasteSpy = undefined;
  });

  it('notifies subscribers when a pane reports a mode flip', () => {
    let seen = 0;
    const off = subscribeTerminalBus(() => {
      seen++;
    });
    notifyTerminalBus();
    expect(seen).toBe(1);
    off();
  });

  it('records a paste on the harness spy when one exists', () => {
    const spy: Array<{ sessionId: string; text: string }> = [];
    (window as unknown as { __conduitPasteSpy?: unknown }).__conduitPasteSpy = spy;
    const off = registerTerminal('s1', {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => true,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    });
    pasteToTerminal('s1', 'payload');
    expect(spy).toEqual([{ sessionId: 's1', text: 'payload' }]);
    off();
    (window as unknown as { __conduitPasteSpy?: unknown }).__conduitPasteSpy = undefined;
  });
});

describe('shouldFocusActiveTerminal', () => {
  it('focuses when the Terminal is the visible view and nothing is being typed in', () => {
    expect(shouldFocusActiveTerminal(null, null)).toBe(true);
  });

  it('does NOT focus when a doc/editor tab is the active view', () => {
    expect(shouldFocusActiveTerminal('file:/repo/a.ts', null)).toBe(false);
  });

  // The agent of a clicked notice can arrive after its question has opened.
  it('does NOT take the keyboard from an open question', () => {
    const box = document.createElement('div');
    box.innerHTML = '<div class="reqtpl"><h2 tabindex="-1">Ship it?</h2></div>';
    expect(shouldFocusActiveTerminal(null, box.querySelector('h2'))).toBe(false);
  });

  it('does NOT steal focus from a real form field the user is typing in', () => {
    expect(shouldFocusActiveTerminal(null, el({ tag: 'INPUT' }))).toBe(false);
    expect(shouldFocusActiveTerminal(null, el({ tag: 'TEXTAREA' }))).toBe(false);
    expect(shouldFocusActiveTerminal(null, el({ contentEditable: true }))).toBe(false);
    expect(shouldFocusActiveTerminal(null, el({ inMonaco: true }))).toBe(false);
  });

  it('still focuses when the terminal itself holds focus (xterm textarea is not a form field)', () => {
    expect(
      shouldFocusActiveTerminal(null, el({ tag: 'TEXTAREA', cls: 'xterm-helper-textarea' })),
    ).toBe(true);
  });
});

// The active-session focus effect (app.tsx) composes the predicate with the bus exactly as below;
// assert that composition routes focus to the newly-active session only when the terminal is its
// visible view, and not when a doc tab is showing.
describe('effect wiring (predicate -> bus)', () => {
  const focusOnSwitch = (
    activeId: string,
    docActiveId: string | null,
    focusedEl: Element | null,
  ) => {
    if (shouldFocusActiveTerminal(docActiveId, focusedEl)) requestTerminalFocus(activeId);
  };

  it('requests focus for the newly-active session when its terminal is showing', () => {
    const api = {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => true,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    };
    const off = registerTerminal('s2', api);
    focusOnSwitch('s2', null, null);
    expect(api.focus).toHaveBeenCalledTimes(1);
    off();
  });

  it('does not request focus when the switched-to session has a doc tab active', () => {
    const api = {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => true,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    };
    const off = registerTerminal('s2', api);
    focusOnSwitch('s2', 'review:@review', null);
    expect(api.focus).not.toHaveBeenCalled();
    off();
  });
});

describe('hasRegisteredTerminal', () => {
  const api = (bracketed: boolean) => ({
    focus: () => {},
    paste: () => {},
    bracketedPaste: () => bracketed,
    getSelection: () => '',
    openDetectedLink: vi.fn(),
    showHit: () => false,
  });

  it('is false for a session with no registered terminal', () => {
    expect(hasRegisteredTerminal('nobody')).toBe(false);
  });

  it('is true for a registered terminal even at a bare shell prompt', () => {
    const off = registerTerminal('s1', api(false));
    // The distinction from hasLiveTerminal is the point: bracketed paste is Lane F's gate for
    // multi-line notes, and timed delivery does not go through this module at all.
    expect(hasRegisteredTerminal('s1')).toBe(true);
    expect(hasLiveTerminal('s1')).toBe(false);
    off();
  });

  it('is false again once the terminal unregisters', () => {
    const off = registerTerminal('s2', api(true));
    off();
    expect(hasRegisteredTerminal('s2')).toBe(false);
  });
});

describe('selectionInTerminal', () => {
  it('reads the live selection without disturbing it', () => {
    let selection = 'ENOENT: no such file';
    const off = registerTerminal('s1', {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => false,
      // The guard against reusing terminal-pane's copySelection, which clears after reading:
      // a reader that cleared would leave the second call empty.
      getSelection: () => selection,
      openDetectedLink: vi.fn(),
      showHit: () => false,
    });
    expect(selectionInTerminal('s1')).toBe('ENOENT: no such file');
    expect(selectionInTerminal('s1')).toBe('ENOENT: no such file');
    selection = '';
    expect(selectionInTerminal('s1')).toBe('');
    off();
  });

  it('is empty for a session with no registered terminal', () => {
    expect(selectionInTerminal('nobody')).toBe('');
  });
});

// Plan T9.3 (row 60): the palette's "Terminal: Open Detected Link…".
describe('openDetectedLinkIn', () => {
  it('calls the registered terminal only, and is false when there is none', () => {
    const a = {
      focus: vi.fn(),
      paste: vi.fn(),
      bracketedPaste: () => false,
      getSelection: () => '',
      openDetectedLink: vi.fn(),
      showHit: () => false,
    };
    const b = { ...a, openDetectedLink: vi.fn() };
    const offA = registerTerminal('d1', a);
    const offB = registerTerminal('d2', b);
    expect(openDetectedLinkIn('d2')).toBe(true);
    expect(b.openDetectedLink).toHaveBeenCalledTimes(1);
    expect(a.openDetectedLink).not.toHaveBeenCalled();
    offA();
    offB();
    expect(openDetectedLinkIn('d2')).toBe(false);
    expect(openDetectedLinkIn('never')).toBe(false);
  });
});

describe('showInTerminal', () => {
  const hit = (text: string) => ({ term: 'x', text, sameBelow: 0 });
  const pane = (ready: { is: boolean }) => ({
    focus: vi.fn(),
    paste: vi.fn(),
    bracketedPaste: () => false,
    getSelection: () => '',
    openDetectedLink: vi.fn(),
    showHit: vi.fn(() => ready.is),
  });

  it('keeps the last request until the pane can show it, then hands it over once', () => {
    showInTerminal('h1', hit('old'));
    showInTerminal('h1', hit('new'));
    const ready = { is: false };
    const api = pane(ready);
    const off = registerTerminal('h1', api);
    expect(api.showHit).toHaveBeenLastCalledWith(hit('new'));
    ready.is = true;
    handOverHit('h1');
    handOverHit('h1');
    expect(api.showHit).toHaveBeenCalledTimes(2);
    off();
  });

  it('drops the request of a session its machine no longer lists', () => {
    showInTerminal('h2', hit('here'));
    showInTerminal('h3', hit('gone'));
    const state = { type: 'state', sessions: [{ id: 'h2' }] };
    // Another machine's list says nothing about these.
    emit({ ...state, sessions: [] } as unknown as HostToWebview, crypto.randomUUID());
    emit(state as unknown as HostToWebview);
    const kept = pane({ is: true });
    const dropped = pane({ is: true });
    const offKept = registerTerminal('h2', kept);
    const offDropped = registerTerminal('h3', dropped);
    expect(kept.showHit).toHaveBeenCalledTimes(1);
    expect(dropped.showHit).not.toHaveBeenCalled();
    offKept();
    offDropped();
  });
});
