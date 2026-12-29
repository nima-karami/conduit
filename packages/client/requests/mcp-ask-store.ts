import type { PolicySource, ToolName } from '@conduit/workspace/conduit-mcp/tool-policy';
import type { Handle } from '@conduit/workspace/conduit-mcp/types';
import type { AskAnswer, AskSummary } from '@conduit/workspace/conduit-mcp/ui-types';
import { split } from '@conduit/workspace/contracts/machine-id';
import { useSyncExternalStore } from 'react';
import { post, subscribe } from '../bridge';
import { createMachineStore } from '../host/machine-store';
import { displayHandleNow } from '../messages/display-handle';
import { MCP_FIRST } from '../messages/mcp-first-strings';
import { pushToast } from '../overlays/toast-store';

export interface PendingAskView {
  stale?: boolean;
  askId: string;
  callerSessionId: string;
  callerHandle: Handle;
  tool: ToolName;
  summary: AskSummary;
  args: unknown;
  source: PolicySource;
  grantable: boolean;
}

// A module singleton like use-conduit-mcp.ts: an ask can arrive before the card mounts. A reload
// starts empty: the host ends the asks that hold only while they are on screen, and shows the others again.
let asks: readonly PendingAskView[] = [];
const listeners = new Set<() => void>();
const focusListeners = new Set<() => void>();
// Answered here but possibly ended at the host first (expiry or cancel racing the answer): the
// askClosed that follows must still be told. An answer that won gets no askClosed, so the oldest
// entries age out by count; a racing askClosed lands within one round trip of its answer.
const answered = new Map<string, PendingAskView>();
const ANSWERED_KEPT = 64;

const states = createMachineStore<{ machine: string | null; items: readonly PendingAskView[] }>(
  (values, stale) => {
    asks = values.flatMap(({ machine, items }) =>
      machine && stale.has(machine) ? items.map((a) => ({ ...a, stale: true })) : items,
    );
    listeners.forEach((l) => {
      l();
    });
  },
);
function setAsks(machine: string | null, items: readonly PendingAskView[]) {
  states.set(machine, { machine, items });
}
subscribe((m, machine = null) => {
  const items = states.get(machine)?.items ?? [];
  if (m.type === 'mcp:ask') {
    const { type: _type, ...view } = m;
    const existing = items.findIndex((a) => a.askId === view.askId);
    setAsks(
      machine,
      existing < 0 ? [...items, view] : items.map((a, i) => (i === existing ? view : a)),
    );
    return;
  }
  if (m.type === 'mcp:asksSnapshot') {
    setAsks(machine, m.asks);
    return;
  }
  if (m.type !== 'mcp:askClosed') return;
  if (m.outcome === 'answered') {
    answered.delete(m.askId);
    setAsks(
      machine,
      items.filter((a) => a.askId !== m.askId),
    );
    return;
  }
  const waiting = asks.find((a) => a.askId === m.askId);
  const closed = waiting ?? answered.get(m.askId);
  if (!closed) return;
  answered.delete(m.askId);
  if (waiting)
    setAsks(
      machine,
      items.filter((a) => a.askId !== m.askId),
    );
  const message =
    m.outcome === 'expired'
      ? MCP_FIRST.askExpired(displayHandleNow(closed.callerHandle))
      : MCP_FIRST.askCancelled(displayHandleNow(closed.callerHandle));
  pushToast({ message, variant: 'info' });
});

/** Oldest first. */
export function getAsksSnapshot(): readonly PendingAskView[] {
  return asks;
}

export function subscribeAsks(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useAsks(): readonly PendingAskView[] {
  return useSyncExternalStore(subscribeAsks, getAsksSnapshot);
}

/** Posts mcp:askAnswer and drops the ask locally. */
export function answerAsk(askId: string, answer: AskAnswer): void {
  const ask = asks.find((a) => a.askId === askId);
  if (!ask || ask.stale) return;
  post({ type: 'mcp:askAnswer', askId, answer });
  answered.set(askId, ask);
  if (answered.size > ANSWERED_KEPT) {
    const oldest = answered.keys().next();
    if (!oldest.done) answered.delete(oldest.value);
  }
  const { machine } = split(askId);
  setAsks(
    machine,
    (states.get(machine)?.items ?? []).filter((a) => a.askId !== askId),
  );
}

export function requestAskFocus(): void {
  focusListeners.forEach((l) => {
    l();
  });
}

export function subscribeAskFocus(cb: () => void): () => void {
  focusListeners.add(cb);
  return () => {
    focusListeners.delete(cb);
  };
}
