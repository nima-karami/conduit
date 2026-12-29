import { EMIT_RULES, HOST_RULES } from '@conduit/workspace/contracts/host-rules';
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { mapFields } from './qualify-message';

export class MixedMachineError extends Error {}

export function createRoute() {
  let machine: string | null | undefined;
  return {
    get machine() {
      return machine ?? null;
    },
    /** For a message that names its machine instead of something on it. */
    to(named: string) {
      if (machine !== undefined && named !== machine)
        throw new MixedMachineError('Multiple machines in one request');
      machine = named;
    },
    strip(value: string) {
      const address = split(value);
      if (machine !== undefined && address.machine !== machine)
        throw new MixedMachineError('Multiple machines in one request');
      if (split(address.id).machine !== null) throw new Error('Nested machine prefix');
      machine = address.machine;
      return address.id;
    },
  };
}
/** Only written down here, so these may name what is on another machine. */
const RECORDS = new Set<WebviewToHost['type']>(['log']);
function hasRemoteTarget(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, item]) => {
    if (
      [
        'path',
        'paths',
        'sessionId',
        'sessionIds',
        'messageId',
        'attachmentId',
        'home',
        'roots',
        'root',
      ].includes(key)
    )
      return (Array.isArray(item) ? item : [item]).some(
        (v) => typeof v === 'string' && split(v).machine !== null,
      );
    return hasRemoteTarget(item);
  });
}
/** An agent as the machine that gets the message knows it: its own by id, any other by full address. */
function addressFor(machine: string | null, address: string) {
  const agent = split(address);
  if (agent.machine === machine) return agent.id;
  if (agent.machine === null) throw new MixedMachineError('An agent here needs its full address');
  return address;
}
export function routeMessage(input: WebviewToHost) {
  const rule = HOST_RULES[input.type];
  if (rule.owner !== 'engine' && !RECORDS.has(input.type) && hasRemoteTarget(input))
    return {
      machine: null,
      message: input,
      refused: 'This action requires a file or session on this computer.',
    };
  const route = createRoute();
  if (rule.owner !== 'engine') return { machine: null, message: input };
  let named = input;
  if (input.type === 'mcp:markAllRead' && input.machine !== undefined) {
    const { machine, ...rest } = input;
    route.to(machine);
    named = rest;
  }
  const message = mapFields(named, rule.fields, route.strip);
  // Only now is the machine known, which decides how an address is written.
  const addresses = Object.entries(rule.fields).flatMap(([field, kind]) => {
    const value: unknown = kind === 'address' ? Reflect.get(message, field) : null;
    return typeof value === 'string' ? [[field, addressFor(route.machine, value)] as const] : [];
  });
  return {
    machine: route.machine,
    message: addresses.length > 0 ? { ...message, ...Object.fromEntries(addresses) } : message,
  };
}
export function qualifyMessage(machine: string | null, message: HostToWebview) {
  if (machine === null) return message;
  return mapFields(message, EMIT_RULES[message.type].fields, (value) => qualify(machine, value));
}

export function partition(values: string[]) {
  const groups = new Map<string | null, string[]>();
  for (const value of values) {
    const { machine, id } = split(value);
    if (split(id).machine) throw Error('Nested machine prefix');
    const group = groups.get(machine) ?? [];
    group.push(id);
    groups.set(machine, group);
  }
  return groups;
}
export function wholeSet(message: WebviewToHost) {
  switch (message.type) {
    case 'visible':
      return { groups: partition(message.ids), subset: (ids: string[]) => ({ ...message, ids }) };
    case 'watchFiles':
      return {
        groups: partition(message.paths),
        subset: (paths: string[]) => ({ ...message, paths }),
      };
    case 'changes:subscribe':
      return {
        groups: partition(message.sessionIds),
        subset: (sessionIds: string[]) => ({ ...message, sessionIds }),
      };
  }
}

export function createStateMerger<T extends { sessions: { id: string }[] }>(hasLocal = false) {
  let local: T | null = null;
  const remote = new Map<string, T['sessions']>();
  return (message: T, machine: string | null): T | null => {
    if (machine) {
      if (!hasLocal && !local) local = { ...message, sessions: [] };
      if (message.sessions.length) remote.set(machine, message.sessions);
      else remote.delete(machine);
    } else local = message;
    if (!local || !remote.size) return local;
    return { ...local, sessions: [...local.sessions, ...Array.from(remote.values()).flat()] };
  };
}
