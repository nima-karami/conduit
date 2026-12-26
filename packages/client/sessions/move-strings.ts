const plural = new Intl.PluralRules(undefined);
const number = new Intl.NumberFormat(undefined);
const agents = (n: number) =>
  `${number.format(n)} ${plural.select(n) === 'one' ? 'agent' : 'agents'}`;

export const MOVE_STR = {
  title: (agent: string, parent: string) => `${agent} is working for ${parent}`,
  titleMany: (n: number) => `${agents(n)} are still working`,
  message: (parent: string) => `Move it to ${parent} now, or when it finishes?`,
  messageMany: (parent: string) => `Move them to ${parent} now, or when each finishes?`,
  remove: (parent: string) => `Remove it from ${parent} now, or when it finishes?`,
  removeMany: 'Remove them from their parents now, or when each finishes?',
  worksFor: (agent: string, parent: string) => `${agent}, working for ${parent}`,
  whenFinished: 'Move when finished',
  now: 'Move now',
  cancelMove: 'Cancel move',
  dismiss: 'Dismiss',
  waits: (parent: string | null) =>
    parent === null ? 'Leaves its parent when finished' : `Moves to ${parent} when finished`,
  ended: (parent: string) => `${parent} ended. Not moved`,
  itsParent: 'its parent',
  anotherAgent: 'another agent',
  willMove: (n: number) => `${agents(n)} will move when finished.`,
  failed: {
    some: (n: number, why: string) => `${agents(n)} didn’t move. ${why}`,
    cycle: 'An agent can’t be under itself or its own subagents.',
    offline: (machine: string) => `${machine} is offline.`,
    update: (machine: string) => `Update Conduit on ${machine} to move its agents.`,
    parentEnded: 'The new parent has ended.',
    noAccess: 'The new parent’s owner needs access to it that includes their agents.',
    unknown: 'Conduit didn’t confirm the move.',
  },
};
