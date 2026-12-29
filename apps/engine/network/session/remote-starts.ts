import type { Principal } from '@conduit/protocol/network/access';
import { ChannelClosed } from '@conduit/protocol/network/channel';
import { id } from '@conduit/protocol/network/result';
import type { HostToWebview } from '@conduit/workspace/protocol';
import type { BriefRequest } from '@conduit/workspace/types';
import { z } from 'zod';
import { RpcFault } from '../../transport/pipe';
import type { ChannelHandler } from './accept';
import type { createSessionHost } from './host';
import type { createLaunchService, StartRequest } from './launch';

type Handler = Pick<Parameters<typeof createSessionHost>[0], 'open' | 'resolve'>;
type Result = Extract<HostToWebview, { type: 'openRepo:result' }>;
type StartError = NonNullable<Result['error']>;
interface Deps {
  launch: ReturnType<typeof createLaunchService>['launch'];
  isOwner(person: string): boolean;
  stop(session: string, who: Principal): Promise<void>;
}

/** Shorter than a client waits, so a slow start says so instead of looking lost. */
const ANSWER_MS = 20_000;

const text = z.string().min(1);
const start = z.object({
  type: z.literal('openRepo'),
  path: text,
  agentId: text,
  launchId: id,
  requestId: z.number().optional(),
  roots: z.array(text).max(64).optional(),
  space: z.optional(id),
  brief: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('agent') }),
      z.object({ kind: z.literal('none') }),
      z.object({ kind: z.literal('text'), text: z.string() }),
      z.object({ kind: z.literal('file'), path: text }),
    ])
    .optional() satisfies z.ZodType<BriefRequest | undefined>,
  firstMessage: z.string().optional(),
  confirm: z.object({ guests: z.array(z.string()), rules: z.array(z.string()) }).optional(),
});
const stop = z.object({ type: z.literal('kill'), id: text, requestId: z.number().optional() });
const requested = z.object({ requestId: z.number() });
const awaited = z.object({ post: requested.extend({ type: z.literal('openRepo') }) });

/** What a client that waits for its start hears when it may not start there. Null for any other message. */
export function refusedStart(body: unknown): string | null {
  const asked = awaited.safeParse(body);
  if (!asked.success) return null;
  const message: Result = {
    type: 'openRepo:result',
    requestId: asked.data.post.requestId,
    droppedRoots: [],
    error: 'access-ended',
  };
  return JSON.stringify({ message });
}

const answers: Record<Exclude<StartError, 'server-unavailable'>, true> = {
  'home-missing': true,
  'invalid-path': true,
  'unknown-agent': true,
  'message-invalid': true,
  'messaging-off': true,
  'unknown-space': true,
  'session-ended': true,
  'start-changed': true,
  'access-ended': true,
  'start-failed': true,
  'brief-unreadable': true,
  'brief-too-large': true,
  'brief-invalid': true,
  'brief-io': true,
};
const isAnswer = (message: string): message is StartError => Object.hasOwn(answers, message);

function errorOf(error: unknown): StartError {
  if (!(error instanceof RpcFault)) return 'server-unavailable';
  // What else a space changes on this machine is only its owner's to confirm.
  if (error.kind === 'needs_confirmation') return 'unknown-space';
  return isAnswer(error.message) ? error.message : 'server-unavailable';
}

/** Starts and stops agents for clients on other devices. Everything else goes on to the workbench. */
export function withStarts(workbench: Handler, d: Deps): Handler {
  async function run(
    who: Principal,
    message: unknown,
  ): Promise<Omit<Result, 'type' | 'requestId'>> {
    const parsed = start.safeParse(message);
    if (!parsed.success) return { droppedRoots: [], error: 'server-unavailable' };
    const { type: _type, requestId: _id, launchId, path, confirm, ...asked } = parsed.data;
    const owner = d.isOwner(who.person);
    // The engine reads the file itself, past the folders this person may use.
    if (asked.brief?.kind === 'file' && !owner)
      return { droppedRoots: [], error: 'brief-unreadable' };
    const request: StartRequest = {
      ...asked,
      home: path,
      // Everyone in a space may agree to being seen by the others there, but not to a change of the owner's rules.
      ...(confirm ? { confirm: owner ? confirm : { ...confirm, rules: [] } } : {}),
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ANSWER_MS);
      timer.unref();
    });
    try {
      const made = await Promise.race([d.launch(who, launchId, request), slow]);
      if (made === null) return { droppedRoots: [], checking: true };
      if (made.refusal) return { droppedRoots: [], refusal: made.refusal };
      const { sessionId, droppedRoots = [], messageError, checking } = made;
      return {
        droppedRoots,
        sessionId,
        ...(messageError === undefined ? {} : { messageError }),
        ...(checking ? { checking } : {}),
      };
    } catch (error) {
      return { droppedRoots: [], error: errorOf(error) };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    resolve: workbench.resolve,
    open(channel, who, files) {
      const inner = workbench.open(channel, who, files);
      async function send(message: HostToWebview) {
        try {
          await channel.send(JSON.stringify({ message }));
        } catch (error) {
          if (!(error instanceof ChannelClosed)) throw error;
        }
      }
      async function answer(principal: Principal, message: unknown) {
        const result = await run(principal, message);
        const asked = requested.safeParse(message);
        if (asked.success)
          await send({ type: 'openRepo:result', requestId: asked.data.requestId, ...result });
      }
      async function end(principal: Principal, { id, requestId }: z.infer<typeof stop>) {
        const message = "The agent couldn't be stopped.";
        const ok = await d.stop(id, principal).then(
          () => true,
          () => false,
        );
        if (requestId !== undefined)
          await send({ type: 'session:opResult', requestId, ok, ...(ok ? {} : { message }) });
        else if (!ok) await send({ type: 'error', message });
      }
      return {
        async handle(frame, principal, scope, hold) {
          if (frame.kind === 'workbench' && 'post' in frame.body) {
            const { post } = frame.body;
            const kind = z.object({ type: z.string() }).safeParse(post).data?.type;
            if (kind === 'openRepo') return hold(answer(principal, post));
            const stopping = stop.safeParse(post);
            if (stopping.success) return hold(end(principal, stopping.data));
          }
          await inner.handle(frame, principal, scope, hold);
        },
        restrict: () => inner.restrict(),
        dispose: (reason) => inner.dispose(reason),
      } satisfies ChannelHandler;
    },
  };
}
