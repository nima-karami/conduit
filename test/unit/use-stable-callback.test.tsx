// @vitest-environment jsdom
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { act, useCallback, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { useStableCallback } from '../../webview/use-stable-callback';

let root: Root | undefined;
let gc: () => void;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setFlagsFromString('--expose-gc');
  gc = runInNewContext('gc') as () => void;
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
});

const render = (el: React.ReactNode) => {
  root ??= createRoot(document.createElement('div'));
  act(() => root?.render(el));
};

interface Snapshot {
  rows: number[];
}
interface Props {
  a: Snapshot;
  b: Snapshot;
}

/**
 * Two handlers whose inputs change in different renders: the shape App has many of. The inline
 * handler matters: a value is held by a render's scope only once some closure there uses it.
 */
function WithUseCallback({ a, b }: Props) {
  const readA = useCallback(() => a.rows.length, [a]);
  const readB = useCallback(() => b.rows.length, [b]);
  return <button type="button" onClick={() => readA() + readB()} />;
}
function WithStable({ a, b }: Props) {
  const readA = useStableCallback(() => a.rows.length);
  const readB = useStableCallback(() => b.rows.length);
  return <button type="button" onClick={() => readA() + readB()} />;
}

/** How many of `rounds` alternating snapshots outlive a collection. */
async function kept(Component: (p: Props) => React.ReactNode, rounds: number): Promise<number> {
  const refs: WeakRef<Snapshot>[] = [];
  const snapshot = () => {
    const s = { rows: Array.from({ length: 100 }, (_, i) => i) };
    refs.push(new WeakRef(s));
    return s;
  };
  let props: Props = { a: snapshot(), b: snapshot() };
  for (let i = 0; i < rounds; i++) {
    props = i % 2 === 0 ? { ...props, a: snapshot() } : { ...props, b: snapshot() };
    render(<Component {...props} />);
  }
  // A WeakRef made or read in this turn keeps its target until the turn ends.
  await new Promise((r) => setTimeout(r, 0));
  gc();
  return refs.filter((r) => r.deref() !== undefined).length;
}

describe('useStableCallback', () => {
  it('lets old renders go, where two useCallbacks keep every one of them', async () => {
    const rounds = 40;
    // The control: if React or V8 stops chaining these, the assertion below proves nothing.
    expect(await kept(WithUseCallback, rounds)).toBeGreaterThan(rounds - 5);
    act(() => root?.unmount());
    root = undefined;
    expect(await kept(WithStable, rounds)).toBeLessThan(8);
  });

  it('keeps one identity and runs the committed version, also from a child layout effect', () => {
    const seen: (() => number)[] = [];
    const fromLayout: number[] = [];
    function Child({ read }: { read: () => number }) {
      useLayoutEffect(() => {
        fromLayout.push(read());
      });
      return null;
    }
    function Parent({ n }: { n: number }) {
      const read = useStableCallback(() => n);
      seen.push(read);
      return <Child read={read} />;
    }
    render(<Parent n={1} />);
    render(<Parent n={2} />);
    expect(new Set(seen).size).toBe(1);
    expect(fromLayout).toEqual([1, 2]);
    expect(seen[0]()).toBe(2);
  });
});

describe('useStableCallback with changesWith', () => {
  it('changes identity with those values only, and an old one runs the latest version', () => {
    const seen: (() => string)[] = [];
    function Signal({ on, text }: { on: number; text: string }) {
      seen.push(useStableCallback(() => text, [on]));
      return null;
    }
    render(<Signal on={1} text="a" />);
    render(<Signal on={1} text="b" />);
    render(<Signal on={2} text="c" />);
    expect(seen[1]).toBe(seen[0]);
    expect(seen[2]).not.toBe(seen[0]);
    expect(seen.map((f) => f())).toEqual(['c', 'c', 'c']);
  });
});
