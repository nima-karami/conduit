import { type AttentionEntry, SNOOZE_MS, type SnoozeMap } from '@conduit/workspace/attention';
import type { QuietUntil } from '@conduit/workspace/conduit-mcp/ui-types';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { AttentionReason } from '@conduit/workspace/types';
import { post } from '../bridge';
import { getMachineMcpState, isMachineAway } from '../messages/use-conduit-mcp';
import { snoozeInWindow } from './window-snooze';

export interface MarkAgent {
  id: string;
  episode?: number | undefined;
  completions?: number | undefined;
  seenCompletions?: number | undefined;
  attentionReason?: AttentionReason | undefined;
}

/** What the window shows, as the marks need it. */
export interface MarkSource {
  sessions: readonly MarkAgent[];
  /** Those the Agents list calls finished and unseen. */
  done: ReadonlySet<string>;
  /** The bell's rows, which say whose news waits because it needs you. */
  entries: readonly AttentionEntry[];
  snoozed: SnoozeMap;
  /** Whether that machine (null for this one) is the person's own. */
  owns(machine: string | null): boolean;
}

export let markSource: MarkSource = {
  sessions: [],
  done: new Set(),
  entries: [],
  snoozed: new Map(),
  owns: () => false,
};
export const setMarkSource = (next: MarkSource) => {
  markSource = next;
};

/**
 * Only the owner's state has `quiet`, and only of an engine that takes these calls: a guest and an
 * older machine look the same here. `quiets` of a machine's `state` says neither.
 */
export const takesMarks = (machine: string | null) =>
  getMachineMcpState(machine)?.quiet !== undefined;

/** A view with pending batches registers its flush when first loaded. */
let flushPending = () => {};
export const registerMarkFlush = (flush: () => void) => {
  flushPending = flush;
};

export const flushMarks = () => flushPending();
if (typeof window !== 'undefined') window.addEventListener('pagehide', flushMarks);

const told = new Set<string>();
/** An agent that is looked at was seen, on every device of its owner. */
export function seeAgent(agent: MarkAgent) {
  const { id, episode } = agent;
  const unseen =
    (agent.completions ?? 0) > (agent.seenCompletions ?? 0) || agent.attentionReason === 'bell';
  const machine = split(id).machine;
  const key = `${id}:${episode}`;
  if (episode === undefined || !unseen || told.has(key)) return;
  if (!takesMarks(machine) || isMachineAway(machine)) return;
  told.add(key);
  post({ type: 'attention:seen', episodes: [{ sessionId: id, episode }] });
}

export type QuietTarget = { sessionId: string } | { threadId: string };
const targetId = (target: QuietTarget) =>
  'sessionId' in target ? target.sessionId : target.threadId;

/** No reply: what shows is what the machine's `state.quiet` says. */
function quietThere(target: QuietTarget, until: QuietUntil | null) {
  if (!takesMarks(split(targetId(target)).machine)) return;
  post({ type: 'attention:quiet', target, until });
}

/** An agent can be snoozed on the owner's machines: kept there, or here where it is an older one. */
export function canSnooze(sessionId: string) {
  const { machine } = split(sessionId);
  return takesMarks(machine) || markSource.owns(machine);
}

export function snooze(target: QuietTarget) {
  const machine = split(targetId(target)).machine;
  if (takesMarks(machine)) quietThere(target, Date.now() + SNOOZE_MS);
  else if ('sessionId' in target && markSource.owns(machine)) snoozeInWindow(target.sessionId);
}
export const mute = (target: QuietTarget) => quietThere(target, 'muted');
export const unmute = (target: QuietTarget) => quietThere(target, null);
