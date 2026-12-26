// Back/Forward history stack, generic over the entry type so the editor supplies its own "same place" and coalescing rules. Pure + unit-tested;
// the editor model is packages/client/editor/editor-nav.ts, the React glue packages/client/navigation/use-nav-history.ts.
// See docs/specs/archive/2026-09-22-editor-nav-history.md §3.

export interface NavState<E> {
  readonly stack: readonly E[];
  readonly index: number;
}

export const EMPTY_NAV: NavState<never> = { stack: [], index: -1 };

/** Bounded per window: the oldest entries are evicted from the front on overflow. */
export const NAV_STACK_CAP = 50;

export interface NavOps<E> {
  /** Same place ignoring position — F1 ("the active doc IS the current entry"). */
  sameTarget(a: E, b: E): boolean;
  /** R4: `next` folds into `current` instead of being pushed. */
  coalesces(current: E, next: E): boolean;
  /** The entry that stands for `into` after `next` is folded in. */
  absorb(into: E, next: E): E;
}

export type ApplyResult = 'applied' | 'dead';

export function replaceCurrent<E>(s: NavState<E>, entry: E): NavState<E> {
  if (s.index < 0) return { stack: [entry], index: 0 };
  const stack = s.stack.slice();
  stack[s.index] = entry;
  return { stack, index: s.index };
}

function push<E>(s: NavState<E>, entry: E, ops: NavOps<E>): NavState<E> {
  const cur = s.stack[s.index];
  if (cur !== undefined && ops.coalesces(cur, entry)) {
    return replaceCurrent(s, ops.absorb(cur, entry));
  }
  const stack = s.stack.slice(0, s.index + 1);
  stack.push(entry);
  const evict = Math.max(0, stack.length - NAV_STACK_CAP);
  return { stack: stack.slice(evict), index: stack.length - evict - 1 };
}

/** F1/F2/F3 then push(to). `from === null` is F3. */
export function record<E>(s: NavState<E>, from: E | null, to: E, ops: NavOps<E>): NavState<E> {
  let st = s;
  if (from !== null) {
    const cur = st.stack[st.index];
    st =
      cur !== undefined && ops.sameTarget(cur, from)
        ? replaceCurrent(st, ops.absorb(cur, from))
        : push(st, from, ops);
  }
  return push(st, to, ops);
}

/** §2.3 step 0: fold `live` into the current entry when it is the same place. Never pushes or truncates. */
export function updateCurrent<E>(s: NavState<E>, live: E, ops: NavOps<E>): NavState<E> {
  const cur = s.stack[s.index];
  if (cur === undefined || !ops.sameTarget(cur, live)) return s;
  return replaceCurrent(s, ops.absorb(cur, live));
}

type Is<E> = (e: E) => boolean;

/**
 * Where a step in `dir` lands, or -1. Back considers the current entry itself, because the user
 * may have moved off it without recording (a Terminal tab). A step never lands on an
 * entry that is already on screen: that press would look dead (spec §2.3 step 1).
 */
export function nextLanding<E>(
  s: NavState<E>,
  dir: -1 | 1,
  isLive: Is<E>,
  onScreen: Is<E>,
): number {
  for (let i = dir === -1 ? s.index : s.index + 1; i >= 0 && i < s.stack.length; i += dir) {
    const e = s.stack[i];
    if (isLive(e) && !onScreen(e)) return i;
  }
  return -1;
}

export function drop<E>(s: NavState<E>, i: number): NavState<E> {
  const stack = s.stack.slice();
  stack.splice(i, 1);
  return { stack, index: i <= s.index ? s.index - 1 : s.index };
}

/** Without the entries `gone` names; the current one falls back to what is left before it. */
export function forget<E>(s: NavState<E>, gone: Is<E>): NavState<E> {
  const stack = s.stack.filter((e) => !gone(e));
  const before = s.stack.slice(0, s.index + 1).filter((e) => !gone(e)).length;
  return { stack, index: Math.max(before - 1, stack.length ? 0 : -1) };
}

/** Step with skip-dead: a sync-dead entry is skipped, one `apply` reports dead is dropped. */
export async function traverse<E>(
  s: NavState<E>,
  dir: -1 | 1,
  isLive: Is<E>,
  onScreen: Is<E>,
  apply: (e: E) => Promise<ApplyResult>,
): Promise<NavState<E>> {
  let st = s;
  for (
    let i = nextLanding(st, dir, isLive, onScreen);
    i !== -1;
    i = nextLanding(st, dir, isLive, onScreen)
  ) {
    if ((await apply(st.stack[i])) === 'applied') return { stack: st.stack, index: i };
    st = drop(st, i);
  }
  return st;
}

export const canBack = <E>(s: NavState<E>, isLive: Is<E>, onScreen: Is<E>): boolean =>
  nextLanding(s, -1, isLive, onScreen) !== -1;
export const canForward = <E>(s: NavState<E>, isLive: Is<E>, onScreen: Is<E>): boolean =>
  nextLanding(s, 1, isLive, onScreen) !== -1;
