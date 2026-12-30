import * as z from '@conduit/protocol/zod-mini';
import { split } from './machine-id';

/**
 * What a person marks, dismisses and quiets on one machine (plan 2026-12-28-bell-and-messages). Only the
 * machine's owner sends these.
 */

export const MARK_MAX_IDS = 500;
export const SEEN_MAX_EPISODES = 200;
export const QUIET_MAX_MS = 24 * 60 * 60 * 1000;

const id = z.string().check(z.minLength(1), z.maxLength(256));
/** `${reason}:${handle}:${ref}`, and the handle of a remote agent is a full address. */
const itemId = z.string().check(z.minLength(1), z.maxLength(1024));
const requestId = z.int().check(z.nonnegative());

export const markRead = z.strictObject({
  type: z.literal('mcp:markRead'),
  messageIds: z.array(id).check(z.maxLength(MARK_MAX_IDS)),
});

export const markAllRead = z.strictObject({
  type: z.literal('mcp:markAllRead'),
  requestId,
  /** The newest the window showed; nothing sent later is marked. */
  upTo: z.iso.datetime(),
  /** Only messages from this agent. */
  sessionId: z.optional(id),
  /** Which machine, where no id names it. The window's router takes it off. */
  machine: z.optional(id),
});

export const attentionSeen = z.strictObject({
  type: z.literal('attention:seen'),
  episodes: z
    .array(z.strictObject({ sessionId: id, episode: z.int().check(z.positive()) }))
    .check(z.maxLength(SEEN_MAX_EPISODES)),
});

export const dismissItems = z.strictObject({
  type: z.literal('mcp:dismissItems'),
  itemIds: z.array(itemId).check(z.maxLength(MARK_MAX_IDS)),
});

export const attentionQuiet = z.strictObject({
  type: z.literal('attention:quiet'),
  target: z.union([z.strictObject({ sessionId: id }), z.strictObject({ threadId: id })]),
  /** Epoch ms at most a day away, 'muted', or null to end it. */
  until: z.union([z.int(), z.literal('muted'), z.null()]),
});

/**
 * What one window heard of other machines' owners' quiet state, for the app's own counts and alerts.
 * `machines` are those it hears now. A bad entry is skipped, not the message.
 */
export const QUIET_THERE_MAX = 1000;

export function readQuietThere(message: unknown) {
  const outer = z
    .object({
      machines: z.array(z.unknown()),
      sessions: z.record(z.string(), z.unknown()),
      needs: z.optional(z.array(z.unknown())),
    })
    .safeParse(message);
  if (!outer.success) return null;
  const machines = outer.data.machines.slice(0, QUIET_THERE_MAX).flatMap((m) => {
    const machine = id.safeParse(m);
    return machine.success ? [machine.data] : [];
  });
  const known = new Set(machines);
  const sessions = Object.entries(outer.data.sessions).flatMap(([key, value]) => {
    const machine = split(key).machine;
    const until = z.union([z.int(), z.literal('muted')]).safeParse(value);
    return id.safeParse(key).success && machine && known.has(machine) && until.success
      ? [[key, until.data] as const]
      : [];
  });
  // Not held to `machines`: the bell also counts what a machine that is away still has.
  const needs = (outer.data.needs ?? []).slice(0, QUIET_THERE_MAX).flatMap((value) => {
    const item = itemId.safeParse(value);
    return item.success && split(item.data).machine ? [item.data] : [];
  });
  return { machines: known, sessions: new Map(sessions.slice(0, QUIET_THERE_MAX)), needs };
}

export const markMessage = z.discriminatedUnion('type', [
  markRead,
  markAllRead,
  attentionSeen,
  dismissItems,
  attentionQuiet,
]);
export type MarkMessage = z.infer<typeof markMessage>;

const TYPES = {
  'mcp:markRead': true,
  'mcp:markAllRead': true,
  'attention:seen': true,
  'mcp:dismissItems': true,
  'attention:quiet': true,
} satisfies Record<MarkMessage['type'], true>;
export const isMarkType = (type: unknown): type is MarkMessage['type'] =>
  typeof type === 'string' && Object.hasOwn(TYPES, type);
