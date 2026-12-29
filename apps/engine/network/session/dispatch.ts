import type { Principal, RemoteAction, Resource } from '@conduit/protocol/network/access';
import type { Channel } from '@conduit/protocol/network/channel';
import {
  agentUp,
  eventsUp,
  localhostUp,
  previewUp,
  terminalUp,
  workbenchUp,
} from '@conduit/protocol/network/channel-messages';
import type { DeviceCertificate } from '@conduit/protocol/network/identity';
import { sessionId } from '@conduit/protocol/network/result';
import type { RoutedTool } from '@conduit/protocol/network/tasks';
import { CALL_RULES, HOST_RULES } from '@conduit/workspace/contracts/host-rules';
import { z } from 'zod';

const bodies = {
  terminal: terminalUp,
  localhost: localhostUp,
  workbench: workbenchUp,
  agent: agentUp,
  events: eventsUp,
  preview: previewUp,
};
export type Frame = {
  [K in keyof typeof bodies]: { kind: K; body: z.infer<(typeof bodies)[K]> };
}[keyof typeof bodies];
type Target = { who: Principal; action: RemoteAction; resources: Resource[] | null; frame: Frame };
/** A call whose arguments make no sense. Saying so tells nothing about this machine, only about the call. */
export class UnreadableCall extends Error {
  constructor(readonly id: string) {
    super('Unreadable call');
  }
}
/** Null is refused as no access. Throws `UnreadableCall`. */
export type Resolver = (frame: Frame, name: string, who: Principal) => Resource[] | null;
const terminalActions = {
  attach: 'view',
  resize: 'type',
  ask: 'type',
  answer: 'type',
  take: 'type',
  release: 'view',
  input: 'type',
  submit: 'type',
} as const satisfies Record<z.infer<typeof terminalUp>['t'], RemoteAction>;
const routed = {
  list_agents: 'list',
  open_terminal: 'session.start',
  send_input: 'type',
  read_screen: 'view',
  close_session: 'stop',
  attach_folder: 'machine.settings',
} as const satisfies Record<RoutedTool, RemoteAction>;

/** Routing has found it in the rules, so it is one of a known few and safe to log. */
/** Its type if this message is a post that Conduit knows. Whatever else it says is the sender's own words. */
export function knownPost(body: string) {
  const start = body.slice(0, 128);
  const type = /^\{"post":\{"type":"([\w:.-]{1,64})"/.exec(start)?.[1];
  const number = /^\{"post":\{"type":"[^"]+",(?:"id":"[^"\\]*",)?"requestId":(\d{1,15})[,}]/.exec(
    start,
  );
  return {
    type: type !== undefined && Object.hasOwn(HOST_RULES, type) ? type : 'unknown',
    requestId: number ? Number(number[1]) : undefined,
  };
}
export const postType = z
  .object({ post: z.looseObject({ type: z.string().max(128) }) })
  .transform(({ post: { type, auto, sessionId, requestId } }) => ({
    type,
    auto,
    sessionId,
    requestId,
  }));

/** Clients up to 0.85 still send these. Unknown, they would close the connection; refused, they end only themselves. */
const retired = new Set(['setSessionIcon']);

function lookup<T extends object>(table: T, key: string) {
  if (!Object.hasOwn(table, key)) throw new Error('Unknown command');
  return table[key as keyof T];
}
export function route(
  machine: string,
  from: DeviceCertificate,
  channel: Pick<Channel, 'kind' | 'name'>,
  input: unknown,
  resolve: Resolver,
): Target | null {
  const local: Resource = { kind: 'machine', id: machine };
  const session = (name: string): Resource => ({
    kind: 'session',
    machine,
    session: sessionId.parse(name),
  });
  const { name, kind } = channel;
  if (kind === 'rpc' && name === 'agent') {
    if (from.kind !== 'engine') return null;
    const body = agentUp.parse(input);
    if (body.from.machine !== from.sub) return null;
    const who: Principal = {
      person: from.person,
      device: from.sub,
      via: 'agent',
      session: body.from.session,
    };
    const frame = { kind: 'agent', body } as const;
    const tool = body.body;
    switch (tool.tool) {
      case 'open_session':
        return { frame, who, action: 'session.start', resources: [local] };
      case 'send_message_part':
      case 'discard_message_parts':
      case 'send_message':
        return {
          frame,
          who,
          action: 'message',
          resources: tool.to.machine === machine ? [session(tool.to.session)] : null,
        };
      case 'run': {
        const action = routed[tool.name];
        return {
          frame,
          who,
          action,
          resources: ['list', 'session.start', 'machine.settings'].includes(action)
            ? [local]
            : resolve(frame, name, who),
        };
      }
      case 'submit_worker_report':
        return {
          frame,
          who,
          action: 'task.report',
          resources: tool.to.machine === machine ? resolve(frame, name, who) : null,
        };
      case 'cancel_task':
        return { frame, who, action: 'task.cancel', resources: resolve(frame, name, who) };
    }
  }
  if (from.kind !== 'client') return null;
  const who: Principal = { via: 'client', person: from.person, device: from.sub };
  switch (kind) {
    case 'terminal': {
      const body = terminalUp.parse(input);
      return {
        who,
        frame: { kind, body },
        action: terminalActions[body.t],
        resources: [session(name)],
      };
    }
    case 'localhost': {
      const [target, port] = name.split('/');
      if (Number(port) < 1 || Number(port) > 65535) return null;
      return {
        who,
        frame: { kind, body: localhostUp.parse(input) },
        action: 'localhost',
        resources: [session(target)],
      };
    }
    case 'events':
    case 'preview': {
      const frame =
        kind === 'events'
          ? ({ kind, body: eventsUp.parse(input) } as const)
          : ({ kind, body: previewUp.parse(input) } as const);
      return {
        frame,
        who,
        action: kind === 'events' ? 'view' : 'files.read',
        resources: resolve(frame, name, who),
      };
    }
    case 'rpc': {
      const body = workbenchUp.parse(input);
      const frame = { kind: 'workbench', body } as const;
      if ('post' in body) {
        const { type } = postType.parse(body);
        if (retired.has(type)) return { who, frame, action: 'view', resources: null };
        const rule = lookup(HOST_RULES, type);
        if (rule.owner !== 'engine') return { who, frame, action: 'view', resources: null };
        if (type === 'openRepo') {
          const resources = resolve(frame, name, who);
          const here = resources?.some((r) => r.kind === 'machine' && r.id === machine);
          return { who, frame, action: rule.action, resources: here ? resources : null };
        }
        return {
          who,
          frame,
          action: rule.action,
          resources: rule.on === 'machine' ? [local] : resolve(frame, name, who),
        };
      }
      const rule = lookup(CALL_RULES, body.call);
      return {
        who,
        frame,
        action: rule.action,
        resources: rule.on === 'machine' ? [local] : resolve(frame, name, who),
      };
    }
  }
}
