// see split-editor spec §10 (focus management)
import { type RefObject, useCallback, useLayoutEffect } from 'react';
import { focusWithoutRing } from '../shell/dashboard-pointer-focus';
import { layoutOf } from './doc-groups';
import type { DocsState } from './docs';
import { tabStateKey } from './editor-group-context';

export interface FocusTarget {
  focus(options?: FocusOptions): void;
}

const targets = new Map<string, FocusTarget[]>();
/** `armed` is what held focus at the request: a late mount must not take focus the user moved. */
let pending: { key: string; armed: Element | null; options: FocusOptions | undefined } | null =
  null;
let keyboardLanding = false;

export const terminalFocusKey = (sessionId: string) => `terminal:${sessionId}`;
export const terminalTabFocusKey = (sessionId: string) => `terminal-tab:${sessionId}`;

function focusUnmovedSince(armed: Element | null): boolean {
  const now = document.activeElement;
  return now === armed || now === null || now === document.body;
}

/** Pending keyboard focus can land in a local session or the displayed remote document group. */
export function shownFocusKeys(
  state: DocsState,
  localSessionIds: readonly string[],
  displayedDocOwner: string,
): Set<string> {
  const keys = new Set<string>();
  const sessions = new Set(localSessionIds);
  if (displayedDocOwner) sessions.add(displayedDocOwner);
  for (const session of sessions) {
    layoutOf(state, session).groups.forEach((group, index) => {
      if (group.active !== null) keys.add(tabStateKey(group.active, index === 0 ? 1 : 2));
      else if (index === 0) keys.add(terminalFocusKey(session));
    });
  }
  return keys;
}

export function useTerminalFocusTarget(sessionId: string | undefined, focus: FocusTarget['focus']) {
  useLayoutEffect(() => {
    if (sessionId !== undefined) return registerFocusTarget(terminalFocusKey(sessionId), { focus });
  }, [sessionId, focus]);
}

export function registerFocusTarget(key: string, target: FocusTarget): () => void {
  const list = targets.get(key) ?? [];
  list.push(target);
  targets.set(key, list);
  if (pending?.key === key) {
    const { armed, options } = pending;
    pending = null;
    if (focusUnmovedSince(armed)) target.focus(options);
  }
  return () => {
    const current = targets.get(key);
    const at = current ? current.indexOf(target) : -1;
    if (!current || at < 0) return;
    current.splice(at, 1);
    if (current.length === 0) targets.delete(key);
  };
}

/** A document or terminal that is still coming is to have the focus. */
export const focusIsAwaited = () => pending !== null;

export function requestDocFocus(key: string): void {
  const list = targets.get(key);
  const target = list?.[list.length - 1];
  const options = keyboardLanding ? { focusVisible: true } : undefined;
  pending = target ? null : { key, armed: document.activeElement, options };
  target?.focus(options);
}

/** Runs `command` as keyboard-initiated: a focus it requests, now or at a late mount, is visible. */
export function asKeyboardLanding(command: () => void): void {
  keyboardLanding = true;
  try {
    command();
  } finally {
    keyboardLanding = false;
  }
}

/** A navigation that is not a user activation supersedes a request still waiting to mount. */
export function cancelDocFocus(): void {
  pending = null;
}

/** A request whose tab is no longer the one its group shows is dropped, not kept for a remount. */
export function dropDocFocusUnless(shown: (key: string) => boolean): void {
  if (pending && !shown(pending.key)) pending = null;
}

/** `prefer`, while mounted, takes a requested focus in place of the element itself. */
export function useFocusTargetRef<T extends HTMLElement>(
  key: string | undefined,
  inner?: RefObject<T | null>,
  prefer?: RefObject<HTMLElement | null>,
): (el: T | null) => (() => void) | undefined {
  return useCallback(
    (el: T | null) => {
      if (inner) inner.current = el;
      if (!el) return undefined;
      const target: FocusTarget = {
        focus: (options) => {
          const to = prefer?.current ?? el;
          // A div here is a whole pane; a preferred field or a tab button is a control.
          if (to instanceof HTMLDivElement) focusWithoutRing(to, options);
          else to.focus(options);
        },
      };
      const off = key === undefined ? undefined : registerFocusTarget(key, target);
      return () => {
        off?.();
        if (inner) inner.current = null;
      };
    },
    [key, inner, prefer],
  );
}
