import path from 'node:path';
import type {
  AccessCheck,
  Principal,
  RemoteAction,
  Resource,
} from '@conduit/protocol/network/access';
import type { FieldKind } from '@conduit/workspace/contracts/client-host';
import { type FindRequest, findRequest } from '@conduit/workspace/contracts/find';
import { CALL_RULES, HOST_RULES } from '@conduit/workspace/contracts/host-rules';
import { split } from '@conduit/workspace/contracts/machine-id';
import { parseLspMessage } from '@conduit/workspace/lsp-protocol';
import { isInsideRoot } from '@conduit/workspace/path-guard';
import { z } from 'zod';
import type { SessionReader } from '../compose/module';
import { type Frame, UnreadableCall } from '../network/session/dispatch';
import { allowed } from './config/config-part';
import { fileArguments, gitArguments } from './files/file-arguments';
import { previewAddress } from './preview/channel';
import { type TimersDeps, timerResources } from './timers-part';

export interface ResourceDeps {
  access: AccessCheck | null;
  machine(): string | null;
  sessions: Pick<SessionReader, 'all' | 'roots'>;
  /** The session whose agent asked this and still waits for the answer. */
  requestSession(id: string): string | null;
  timerSession?: TimersDeps['timerSession'];
  askedBy(askId: string): string | null;
  /** The folder a preview token stands for. */
  previewRoot(token: string): string | undefined;
}

type Values = Partial<Record<FieldKind, string[]>>;
class Denied extends Error {}
const deny = (): never => {
  throw new Denied();
};

const text = z.string().min(1);
/** By hand: a message can name tens of thousands of paths, and a schema takes longer over them than the check does. */
function textsOf(value: unknown): string[] {
  const list: unknown[] = Array.isArray(value) ? value : [value];
  const isText = (entry: unknown): entry is string => typeof entry === 'string' && entry !== '';
  return list.every(isText) ? list : deny();
}
const one = <T extends z.ZodType>(schema: T) => z.tuple([schema]);
const findArgs = one(z.custom<FindRequest>((arg) => findRequest.safeParse(arg).success));

/** The ids and paths in the arguments of each call that acts on a session's files. */
const callValues: Record<string, (args: unknown[]) => Values> = {
  writeFile: (args) => ({ path: [fileArguments.writeFile.parse(args)[0]] }),
  gitAction(args) {
    const [q] = gitArguments.parse(args);
    // Git actions take a path from the root or an absolute one; both must stay in the root.
    const inside = [...('path' in q ? [q.path] : []), ...(('paths' in q && q.paths) || [])];
    return { path: [q.root], relative: inside };
  },
  fsMutate(args) {
    const [q] = fileArguments.fsMutate.parse(args);
    return { path: q.op === 'rename' ? [q.from, q.to] : [q.path] };
  },
  fsMove: (args) => ({ path: fileArguments.fsMove.parse(args).slice(0, 2).map(String) }),
  fsCopy: (args) => ({ path: fileArguments.fsCopy.parse(args).slice(0, 2).map(String) }),
  readFileChunk: (args) => ({ path: [fileArguments.readFileChunk.parse(args)[0].path] }),
  readTree(args) {
    const [q] = fileArguments.readTree.parse(args);
    return { path: [q.path], relative: 'first' in q ? q.first : [] };
  },
  upload: (args) => {
    const [part] = fileArguments.upload.parse(args);
    // The window can discard its own temporary data after its permission to the folder has gone.
    return 'entry' in part && part.entry === 'cancel' ? {} : { path: [part.folder] };
  },
  pasteFiles: (args) => ({ session: [z.tuple([text]).rest(z.unknown()).parse(args)[0]] }),
  previewOrigin: (args) => ({ path: [one(text).parse(args)[0]] }),
  find(args) {
    const [q] = findArgs.parse(args);
    // Without a session it names nothing: the handler goes over only those this client is shown.
    return q.do === 'start' && q.query.session ? { session: [q.query.session] } : {};
  },
};
/** The terminal's own channel starts and resizes it, and asks for more than this rule does. */
const ANOTHER_CHANNEL = new Set(['term:start', 'term:resize', 'term:submit']);

function lspValues(call: string, args: unknown[]): Values {
  const message = parseLspMessage(one(z.unknown()).parse(args)[0]);
  if (message?.type !== call) return deny();
  // One ends a request of the same client, the other shows only what this client may see.
  if (message.type === 'lsp:cancel' || message.type === 'lsp:statusSnapshot') return {};
  if ('paths' in message) return { path: message.paths };
  return 'path' in message ? { path: [message.path] } : deny();
}

/** The handler asks the disk about each one, which takes far longer than the check here. */
const PATHS_MAX = 2000;

/** An absolute path that resolving wouldn't change. With many paths, resolving is most of the work. */
const isPlain = (target: string) => path.sep === '/' && !/\/\.{0,2}(?:\/|$)/.test(target);

/**
 * Names every session and space a remote message touches, so the engine can ask about each one. A path counts only
 * inside a session's folders. This compares names, not the disk: the handler checks the real path again.
 */
export function createResources(d: ResourceDeps) {
  /**
   * Finds the sessions that hold a path. It looks up only the parts of the path that are as long as a root, so its
   * time doesn't grow with the number of sessions.
   */
  function holders(sessions: { id: string; roots: string[]; usable: boolean }[]) {
    const fold = (file: string) => (process.platform === 'win32' ? file.toLowerCase() : file);
    const at = new Map<string, { id: string; usable: boolean }>();
    for (const { id, roots, usable } of sessions)
      for (const root of roots) {
        const full = fold(path.resolve(root));
        const key = full.endsWith(path.sep) ? full.slice(0, -1) : full;
        if (usable ? !at.get(key)?.usable : !at.has(key)) at.set(key, { id, usable });
      }
    const lengths = [...new Set([...at.keys()].map((key) => key.length))];
    return (target: string) => {
      const file = fold(isPlain(target) ? target : path.resolve(target)) + path.sep;
      let refused: { id: string; usable: boolean } | undefined;
      for (const length of lengths) {
        if (file[length] !== path.sep) continue;
        const holder = at.get(file.slice(0, length));
        if (holder?.usable) return holder;
        refused ??= holder;
      }
      return refused;
    };
  }

  function resourcesOf(values: Values, action: RemoteAction, who: Principal): Resource[] {
    const machine = d.machine();
    const { access } = d;
    if (!machine || !access) return deny();
    // Whose they are is known only to the part of the engine that holds them.
    if (values.lookup?.length || values.nested?.length) return deny();
    const session = (id: string): Resource => ({ kind: 'session', machine, session: id });
    const named = values.session ?? [];
    const found = new Map<string, Resource>();
    const add = (on: Resource) => found.set(JSON.stringify(on), on);
    for (const id of named) add(session(id));
    for (const id of values.space ?? []) add({ kind: 'space', id });

    const paths = values.path ?? [];
    if (paths.length + (values.relative?.length ?? 0) > PATHS_MAX) return deny();
    if (paths.length) {
      // Each session is asked about once, not for every path.
      const near = (named.length ? named : d.sessions.all()).map((id) => ({
        id,
        roots: d.sessions.roots(id),
        usable: access.decide(who, action, session(id)).ok,
      }));
      const holderOf = holders(near);
      const touched = new Set<string>();
      for (const target of paths) {
        if (!path.isAbsolute(target)) return deny();
        const holder = holderOf(target);
        if (holder?.usable) {
          touched.add(holder.id);
          continue;
        }
        // Enough to refuse the message, whatever else it names.
        return holder ? [...touched, holder.id].map(session) : deny();
      }
      if (!named.length) for (const id of touched) add(session(id));
    }
    const base = paths[0] ?? d.sessions.roots(named[0] ?? '')[0];
    for (const inside of values.relative ?? [])
      if (!base || !isInsideRoot(path.resolve(base, inside), base)) return deny();
    return [...found.values()];
  }

  /** The folder is checked where the agent starts. This computer's own id for a space means nothing to another. */
  function newAgent(message: Record<string, unknown>): Resource[] {
    const machine = d.machine();
    if (!machine || !d.access || message.projectId != null) return deny();
    const space = text.optional().parse(message.space);
    return [
      { kind: 'machine', id: machine },
      ...(space ? [{ kind: 'space' as const, id: space }] : []),
    ];
  }

  /** A question that has ended touches nothing, and the handler says so. */
  function answered(message: Record<string, unknown>, who: Principal): Resource[] {
    const asked = d.askedBy(text.parse(message.askId));
    return asked === null ? [] : resourcesOf({ session: [asked] }, 'answer', who);
  }

  function read(frame: Frame, name: string, who: Principal): Resource[] {
    if (frame.kind === 'preview') {
      const root = d.previewRoot(name);
      if (!root) return deny();
      // A path that names no file is answered by the channel. Refusing it here would close the page.
      const below = previewAddress(name, frame.body.path)?.segments ?? [];
      return resourcesOf({ path: [path.join(root, ...below)] }, 'files.read', who);
    }
    // No stream is open to a remote client yet, so no name can be one.
    if (frame.kind !== 'workbench') return deny();
    const { body } = frame;
    if ('call' in body) {
      const { call, args } = body;
      if (!Object.hasOwn(CALL_RULES, call)) return deny();
      const rule = CALL_RULES[call as keyof typeof CALL_RULES];
      if (rule.on !== 'fields') return deny();
      const values = call.startsWith('lsp:') ? lspValues(call, args) : callValues[call]?.(args);
      return values ? resourcesOf(values, rule.action, who) : deny();
    }
    const message = z.looseObject({ type: z.string() }).parse(body.post);
    if (!Object.hasOwn(HOST_RULES, message.type) || ANOTHER_CHANNEL.has(message.type))
      return deny();
    const rule = HOST_RULES[message.type as keyof typeof HOST_RULES];
    if (message.type === 'openRepo') return newAgent(message);
    if (message.type === 'mcp:personMessage' && who.via !== 'client') return deny();
    if (message.type === 'mcp:requestAnswer') {
      if (who.via !== 'client') return deny();
      const session = d.requestSession(text.parse(message.requestId));
      return session === null ? [] : resourcesOf({ session: [session] }, 'answer', who);
    }
    if (message.type === 'mcp:askAnswer') return answered(message, who);
    // A client's own window. An answer names no session: it counts only on the channel that was
    // asked, see mcp/viewers.ts.
    if (message.type === 'window:focus' || message.type === 'mcp:uiResult')
      return who.via === 'client' ? [] : deny();
    if (rule.owner !== 'engine' || rule.on !== 'fields') return deny();
    if (
      (message.type === 'review:loadNotes' ||
        message.type === 'review:setNotes' ||
        message.type === 'review:setMark') &&
      allowed({ ...d, who })
    ) {
      const root = text.parse(message.root);
      const machine = d.machine();
      // Only the window's review handler knows which repo its session actually detected.
      const session =
        path.isAbsolute(root) &&
        !root.includes('\0') &&
        d.sessions
          .all()
          .find(
            (id) =>
              d.sessions.roots(id).some((folder) => isInsideRoot(folder, root)) &&
              !!machine &&
              d.access?.decide(who, rule.action, { kind: 'session', machine, session: id }).ok,
          );
      if (session && machine) return [{ kind: 'session', machine, session }];
    }
    const timed = timerResources(message, d.timerSession ?? (() => undefined));
    if (timed !== null)
      return who.via === 'client' && timed.length
        ? resourcesOf({ session: timed }, rule.action, who)
        : deny();
    const values: Values = {};
    const fields = Object.entries(rule.fields);
    // An empty list names nothing; a message without any of its fields is malformed.
    if (fields.every(([field]) => message[field] == null)) return deny();
    for (const [field, kind] of fields) {
      if (kind === 'text' || message[field] == null) continue;
      // These describe a search or a review within the named session or root.
      // Only the handler parses them. They grant no additional filesystem access.
      if (
        kind === 'nested' &&
        ((field === 'patch' && message.type === 'review:setNotes') ||
          (field === 'mark' && message.type === 'review:setMark') ||
          (field === 'scope' &&
            (message.type === 'searchFiles' || message.type === 'contentSearch')) ||
          (field === 'tokens' && message.type === 'resolvePathToken'))
      ) {
        if (
          field === 'tokens'
            ? typeof message.sessionId !== 'string'
            : typeof message.root !== 'string'
        )
          return deny();
        continue;
      }
      if (kind === 'address') {
        // An agent on another machine is not this one's to protect. One here is, however it is written.
        const { machine, id } = split(text.parse(message[field]));
        if (machine === null || machine === d.machine())
          values.session = [...(values.session ?? []), id];
        continue;
      }
      const more = kind === 'nested' ? [field] : textsOf(message[field]);
      values[kind] = values[kind]?.concat(more) ?? more;
    }
    return resourcesOf(values, rule.action, who);
  }

  /** Null when it can't tell, which is denied. An empty list means the message touches nothing. */
  return (frame: Frame, name: string, who: Principal): Resource[] | null => {
    try {
      return read(frame, name, who);
    } catch (error) {
      if (error instanceof z.ZodError && frame.kind === 'workbench' && 'call' in frame.body)
        throw new UnreadableCall(frame.body.id);
      if (error instanceof Denied || error instanceof z.ZodError) return null;
      throw error;
    }
  };
}
