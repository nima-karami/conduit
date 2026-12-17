// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { docsReducer, initialDocs } from '../../webview/docs';
import { tabStateKey } from '../../webview/editor-group-context';
import {
  asKeyboardLanding,
  cancelDocFocus,
  dropDocFocusUnless,
  type FocusTarget,
  registerFocusTarget,
  requestDocFocus,
  shownFocusKeys,
  terminalFocusKey,
} from '../../webview/focus-targets';

function target(): FocusTarget & { focused: number } {
  const t = {
    focused: 0,
    focus: () => {
      t.focused += 1;
    },
  };
  return t;
}

let teardowns: (() => void)[] = [];
beforeEach(() => {
  cancelDocFocus();
  for (const t of teardowns) t();
  teardowns = [];
});
const reg = (key: string, t: FocusTarget) => {
  const off = registerFocusTarget(key, t);
  teardowns.push(off);
  return off;
};

const doc2 = tabStateKey('file:/w/a.ts', 2);
const doc1 = tabStateKey('file:/w/a.ts', 1);

describe('focus-targets — per-(doc, group) focus requests', () => {
  it('a request for (doc, 2) is not consumed by (doc, 1) or by an unrelated doc; (doc, 2) takes it', () => {
    requestDocFocus(doc2);
    const sameDocOtherGroup = target();
    reg(doc1, sameDocOtherGroup);
    const unrelated = target();
    reg(tabStateKey('file:/w/b.ts', 2), unrelated);
    expect(sameDocOtherGroup.focused).toBe(0);
    expect(unrelated.focused).toBe(0);

    const right = target();
    reg(doc2, right);
    expect(right.focused).toBe(1);
  });

  it('a consumed request focuses only once', () => {
    requestDocFocus(doc2);
    reg(doc2, target());
    const again = target();
    reg(doc2, again);
    expect(again.focused).toBe(0);
  });

  it('cancelDocFocus clears a pending request', () => {
    requestDocFocus(doc2);
    cancelDocFocus();
    const t = target();
    reg(doc2, t);
    expect(t.focused).toBe(0);
  });

  it('a newer request supersedes the pending one', () => {
    requestDocFocus(doc2);
    requestDocFocus(doc1);
    const old = target();
    reg(doc2, old);
    expect(old.focused).toBe(0);
    const current = target();
    reg(doc1, current);
    expect(current.focused).toBe(1);
  });

  it('a mounted target is focused at once and leaves nothing pending', () => {
    const t = target();
    reg(doc1, t);
    requestDocFocus(doc1);
    expect(t.focused).toBe(1);
    const later = target();
    reg(doc1, later);
    expect(later.focused).toBe(0);
  });

  it('a request for a mounted target supersedes an older pending one', () => {
    requestDocFocus(doc2);
    const mounted = target();
    reg(doc1, mounted);
    requestDocFocus(doc1);
    const stale = target();
    reg(doc2, stale);
    expect(mounted.focused).toBe(1);
    expect(stale.focused).toBe(0);
  });

  it('the newest registration of a key is the one focused, and a stale teardown keeps it', () => {
    const first = target();
    const offFirst = reg(doc1, first);
    const second = target();
    reg(doc1, second);
    offFirst();
    requestDocFocus(doc1);
    expect(second.focused).toBe(1);
    expect(first.focused).toBe(0);
  });

  it("the Terminal's key is per session", () => {
    requestDocFocus(terminalFocusKey('S1'));
    const other = target();
    reg(terminalFocusKey('S2'), other);
    const own = target();
    reg(terminalFocusKey('S1'), own);
    expect(other.focused).toBe(0);
    expect(own.focused).toBe(1);
  });
});

describe('focus-targets — a pending request expires', () => {
  const button = () => {
    const el = document.createElement('button');
    document.body.append(el);
    teardowns.push(() => el.remove());
    return el;
  };

  it('is dropped when focus has moved since the request', () => {
    const before = button();
    before.focus();
    requestDocFocus(doc2);
    button().focus();
    const t = target();
    reg(doc2, t);
    expect(t.focused).toBe(0);
  });

  it('is taken when focus is where it was at the request', () => {
    const before = button();
    before.focus();
    requestDocFocus(doc2);
    const t = target();
    reg(doc2, t);
    expect(t.focused).toBe(1);
  });

  it('is taken when focus fell to <body> or its element left the document', () => {
    const before = button();
    before.focus();
    requestDocFocus(doc2);
    before.blur();
    const onBody = target();
    reg(doc2, onBody);
    expect(onBody.focused).toBe(1);

    const gone = button();
    gone.focus();
    requestDocFocus(doc1);
    gone.remove();
    const afterRemoval = target();
    reg(doc1, afterRemoval);
    expect(afterRemoval.focused).toBe(1);
  });

  it('is dropped when its element left the document and focus now sits on another live element', () => {
    const gone = button();
    gone.focus();
    requestDocFocus(doc1);
    gone.remove();
    button().focus();
    const t = target();
    reg(doc1, t);
    expect(t.focused).toBe(0);
  });

  it('is dropped when its tab stops being the one its group shows', () => {
    requestDocFocus(doc2);
    dropDocFocusUnless((key) => key === doc1);
    const t = target();
    reg(doc2, t);
    expect(t.focused).toBe(0);
  });

  it('survives while its tab is still shown', () => {
    requestDocFocus(doc2);
    dropDocFocusUnless((key) => key === doc2);
    const t = target();
    reg(doc2, t);
    expect(t.focused).toBe(1);
  });
});

describe('focus-targets — keyboard landings paint the focus ring', () => {
  const recorder = () => {
    const seen: (FocusOptions | undefined)[] = [];
    return { seen, focus: (options?: FocusOptions) => seen.push(options) };
  };

  it('a keyboard command focuses a mounted target with focusVisible', () => {
    const t = recorder();
    reg(doc1, t);
    asKeyboardLanding(() => requestDocFocus(doc1));
    expect(t.seen).toEqual([{ focusVisible: true }]);
  });

  it('a late mount keeps the keyboard request’s focusVisible', () => {
    asKeyboardLanding(() => requestDocFocus(doc2));
    const t = recorder();
    reg(doc2, t);
    expect(t.seen).toEqual([{ focusVisible: true }]);
  });

  it('a request outside a keyboard command passes no options, now or at a late mount', () => {
    const now = recorder();
    reg(doc1, now);
    requestDocFocus(doc1);
    requestDocFocus(doc2);
    const late = recorder();
    reg(doc2, late);
    expect(now.seen).toEqual([undefined]);
    expect(late.seen).toEqual([undefined]);
  });

  it('the keyboard scope ends with the command, even when it throws', () => {
    expect(() =>
      asKeyboardLanding(() => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    const t = recorder();
    reg(doc1, t);
    requestDocFocus(doc1);
    expect(t.seen).toEqual([undefined]);
  });
});

it('keeps remote focus pending through attach only while its terminal is selected', () => {
  const machine = { machineId: 'studio', sessionId: 'worker' };
  const remote = 'remote:studio:worker';
  const remoteTerminal = terminalFocusKey(remote);
  const withFile = docsReducer(initialDocs, {
    type: 'open',
    kind: 'remote-file',
    path: '/work/note.txt',
    machine,
    sessionId: remote,
  });
  const withTerminal = docsReducer(withFile, { type: 'activate', id: null, sessionId: remote });
  expect(shownFocusKeys(withFile, [], remote).has(remoteTerminal)).toBe(false);
  expect(shownFocusKeys(withTerminal, [], 'remote:studio:elsewhere').has(remoteTerminal)).toBe(
    false,
  );

  asKeyboardLanding(() => requestDocFocus(remoteTerminal));
  const shown = shownFocusKeys(withTerminal, [], remote);
  dropDocFocusUnless((key) => shown.has(key));
  const terminal = target();
  reg(remoteTerminal, terminal);
  expect(terminal.focused).toBe(1);
});
