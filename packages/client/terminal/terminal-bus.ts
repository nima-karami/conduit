// The one channel between the rest of the renderer and a session's live xterm. Widened from the
// old focus-only fan-out (terminal-focus-bus.ts) into a sessionId-keyed REGISTRY, because Lane F's
// handoff has to ask a question a fan-out cannot answer — "does this session have a live terminal
// right now?" — and has to deliver text to that one terminal (spec 2026-08-27-review-supercharge
// §2 Lane F).
//
// Paste goes through xterm's own paste(). That wraps the text in ESC[200~ ... ESC[201~ ONLY when
// the foreground program has turned bracketed paste on (DECSET 2004) — it is not a property of
// paste() itself. Without it every newline in a multi-line handoff is a carriage return, and a
// session sitting at a bare shell prompt would EXECUTE each line of the reviewer's notes. So the
// mode is a precondition here, not an assumption: a terminal that does not report it is treated as
// having no terminal at all, and the caller falls back to the clipboard. Raw `term:input` (what
// mention-bus.ts uses for a short reference) bypasses bracketing entirely and is never used.

import { split } from '@conduit/workspace/contracts/machine-id';
import { subscribe } from '../bridge';
import { isTypingEntry } from '../typing-guard';
import type { TerminalHit } from './terminal-hit';

export interface TerminalApi {
  focus(): void;
  /** xterm's paste(). Only safe for multi-line text while `bracketedPaste()` is true. */
  paste(text: string): void;
  /** Live read of xterm's `modes.bracketedPasteMode` — the foreground program owns it, so it
   *  changes as the user moves between an agent TUI and a bare shell prompt. */
  bracketedPaste(): boolean;
  /** The text selected in this terminal RIGHT NOW; '' when nothing is selected. Must NOT clear
   *  the selection — seeding search from it has to leave what the user highlighted on screen. */
  getSelection(): string;
  /** The keyboard path to this terminal's path links: a picker over the ones on screen (spec
   *  2026-10-16-terminal-path-links row 60). */
  openDetectedLink(): void;
  /** Opens the find bar on a match of a search. False while the history isn't all shown yet. */
  showHit(hit: TerminalHit): boolean;
}

const terminals = new Map<string, TerminalApi>();

// Anything that RENDERS from `hasLiveTerminal` has to re-render when the registry changes, and a
// terminal registering is not a React state update. One version counter, read through
// useSyncExternalStore, is what keeps the handoff control's label from going stale.
let version = 0;
const busListeners = new Set<() => void>();

function bump(): void {
  version += 1;
  busListeners.forEach((l) => {
    l();
  });
}

/** Tell readers something they render from has changed — today, a session's bracketed-paste
 *  mode, which xterm only reveals through the escape sequences its program writes. */
export function notifyTerminalBus(): void {
  bump();
}

export function subscribeTerminalBus(cb: () => void): () => void {
  busListeners.add(cb);
  return () => {
    busListeners.delete(cb);
  };
}

export function getTerminalBusVersion(): number {
  return version;
}

/**
 * Register a session's live terminal. Returns the unregister. The unregister is IDENTITY-CHECKED:
 * React can mount a replacement before it runs the old instance's cleanup, and a blind delete
 * would then evict the terminal that is actually on screen.
 */
export function registerTerminal(sessionId: string, api: TerminalApi): () => void {
  terminals.set(sessionId, api);
  bump();
  handOverHit(sessionId);
  return () => {
    if (terminals.get(sessionId) !== api) return;
    terminals.delete(sessionId);
    bump();
  };
}

/** Asked for and not yet shown. */
const hits = new Map<string, TerminalHit>();
let watching = false;

/** A session that is gone takes its request along: the list of its machine no longer names it. */
function watchSessions(): void {
  if (watching) return;
  watching = true;
  subscribe((message, machine = null) => {
    if (message.type !== 'state') return;
    const listed = new Set(message.sessions.map((session) => session.id));
    for (const id of hits.keys())
      if (split(id).machine === machine && !listed.has(id)) hits.delete(id);
  });
}

/** May be called before the session's terminal is there. Of several requests for it, the last counts. */
export function showInTerminal(sessionId: string, hit: TerminalHit): void {
  watchSessions();
  hits.set(sessionId, hit);
  handOverHit(sessionId);
}

/** A pane calls this once it can show what waits for it. */
export function handOverHit(sessionId: string): void {
  const hit = hits.get(sessionId);
  if (hit && terminals.get(sessionId)?.showHit(hit)) hits.delete(sessionId);
}

/**
 * Whether a multi-line paste can safely reach this session: a registered terminal whose foreground
 * program has bracketed paste ON. A live terminal at a bare `cmd.exe` prompt answers FALSE — the
 * text would be executed line by line.
 */
export function hasLiveTerminal(sessionId: string): boolean {
  return terminals.get(sessionId)?.bracketedPaste() === true;
}

/**
 * Whether this session has a terminal mounted at all — registry presence, no mode check. Used
 * ONLY for dialog copy ("this session isn't running"); timed delivery is host-side and never
 * routes through this module, which is what leaves hasLiveTerminal's bracketed-paste
 * precondition honest (spec 2026-08-28-timed-messages §2 "Delivery").
 */
export function hasRegisteredTerminal(sessionId: string): boolean {
  return terminals.has(sessionId);
}

/** A session's terminal selection, or '' when it has no terminal registered. */
export function selectionInTerminal(sessionId: string): string {
  return terminals.get(sessionId)?.getSelection() ?? '';
}

/** The palette's "Terminal: Open Detected Link…". False when the session has no terminal. */
export function openDetectedLinkIn(sessionId: string): boolean {
  const api = terminals.get(sessionId);
  if (!api) return false;
  api.openDetectedLink();
  return true;
}

/** Hand focus to a session's terminal. Name unchanged from the focus bus — see the callers. */
export function requestTerminalFocus(sessionId: string): void {
  terminals.get(sessionId)?.focus();
}

interface PasteSpy {
  __conduitPasteSpy?: Array<{ sessionId: string; text: string }>;
}

/** Deliver text to a session's terminal. False when it has none (the caller offers a fallback). */
export function pasteToTerminal(sessionId: string, text: string): boolean {
  const api = terminals.get(sessionId);
  // Re-checked at delivery, not just at render: the user can drop out of the agent TUI between
  // the button rendering and the click.
  if (!api || !api.bracketedPaste()) return false;
  api.paste(text);

  // Test observability (opt-in), mirroring window.__terms in terminal-pane.tsx: a harness that
  // pre-creates the array gets every DELIVERY; nothing creates it in production, so this is inert.
  // Recorded after the guards so a refused attempt is never logged as a delivery.
  const spy = (window as unknown as PasteSpy).__conduitPasteSpy;
  if (spy) spy.push({ sessionId, text });
  return true;
}

/**
 * Whether switching to a session should pull keyboard focus into its terminal. Only when the
 * Terminal — not a doc/editor/web tab — is that session's visible view (its doc `activeId` is
 * `null`), and never while focus sits in a real form field the user is typing in (switching
 * sessions from, e.g., the search box must not yank focus out of it), or in an open question, or
 * the answer would be typed into the agent. See the active-session focus effect in app.tsx.
 */
export function shouldFocusActiveTerminal(
  docActiveId: string | null,
  focusedEl: Element | null,
): boolean {
  return docActiveId === null && !isTypingEntry(focusedEl) && !focusedEl?.closest('.reqtpl');
}
