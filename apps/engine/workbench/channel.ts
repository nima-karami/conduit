import type { Principal } from '@conduit/protocol/network/access';
import { type Channel, ChannelClosed } from '@conduit/protocol/network/channel';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { HOST_RULES } from '@conduit/workspace/contracts/host-rules';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { z } from 'zod';
import type { ChannelHandler } from '../network/session/accept';
import { RpcFault } from '../transport/pipe';
import type { createHost, Files, HostDeps } from './host';
import { type Outbound, typeOf } from './part';
import { refusalFor } from './refusals';
import { createSendQueue } from './send-queue';

/** What one client may have going. Cancels aren't counted: they are what makes room. */
const REQUESTS_AT_ONCE = 64;
const CHARS_AT_ONCE = 64 * 1024 * 1024;
const fileRead = z.object({
  type: z.literal('readFile'),
  path: z.string(),
  auto: z.boolean().optional(),
  requestId: z.number().optional(),
});
const tabFiles = z.object({ type: z.literal('watchFiles'), paths: z.array(z.string()) });
const CANCELS = new Set<unknown>(['folders.cancelSearch', 'lsp:cancel']);

const codes: Partial<Record<RpcFault['kind'], NetworkErrorCode>> = {
  not_found: 'not_found',
  refused: 'limit',
};
const codeOf = (error: unknown): NetworkErrorCode =>
  (error instanceof RpcFault && codes[error.kind]) || 'invalid';

/**
 * A client on another device, through its sealed channel. Access was asked about each request before it comes here;
 * `files` is that answer. A request that fails is answered, because closing would take the person's other work along.
 */
export function openWorkbenchChannel(
  host: ReturnType<typeof createHost>,
  channel: Pick<Channel, 'send'> & { close(reason: NetworkErrorCode): void },
  who: Principal,
  log: HostDeps['log'],
): ChannelHandler {
  const send = async (text: string, first?: boolean): Promise<'sent' | 'too-large' | 'closed'> => {
    try {
      await channel.send(text, first);
      return 'sent';
    } catch (error) {
      if (!(error instanceof ChannelClosed)) throw error;
      // Then the channel is as it was: it refused one message for its size.
      return error.code === 'limit' ? 'too-large' : 'closed';
    }
  };

  async function whole(message: HostToWebview, text: string, click: boolean): Promise<boolean> {
    const result = await send(text, click);
    if (result !== 'too-large') return result === 'sent';
    let instead: HostToWebview;
    if (message.type === 'fileContent') {
      const { path, language } = message.doc;
      const nothing = { content: '', truncated: false, binary: false };
      const why = 'This file is too large to open from another device.';
      instead = { ...message, doc: { path, language, ...nothing, error: why } };
    } else
      instead = { type: 'error', message: 'An answer was too large to send to another device.' };
    return (await send(JSON.stringify({ message: instead }))) === 'sent';
  }

  // More than the channel sends at once would wait in there, past the last look at who may have it.
  const queue = createSendQueue(whole);
  const client = host.open(who, queue.send);
  let ended = false;

  let requests = 0;
  let chars = 0;

  async function limited<T>(name: unknown, request: unknown, run: () => Promise<T>): Promise<T> {
    if (CANCELS.has(name)) return run();
    const size = JSON.stringify(request).length;
    if (requests >= REQUESTS_AT_ONCE || chars + size > CHARS_AT_ONCE)
      throw new RpcFault('refused', 'Too much at once');
    requests += 1;
    chars += size;
    try {
      return await run();
    } finally {
      requests -= 1;
      chars -= size;
    }
  }

  /** What the queue learns from a request: a file somebody waits for, and which files still have a tab. */
  function note(message: unknown): (() => void) | undefined {
    const read = fileRead.safeParse(message).data;
    // The app marks what it reads again by itself, and gives a check on the side an id.
    if (read && read.requestId === undefined) return queue.reading(read.path, !read.auto);
    const tabs = tabFiles.safeParse(message).data;
    if (tabs) queue.tabs(tabs.paths);
  }

  /** False when it was refused, so that a refused watch isn't taken for one that replaced the last. */
  async function post(message: unknown, files: Files): Promise<boolean> {
    const answered = note(message);
    try {
      await limited(typeOf(message), message, () => client.post(message, files));
      // Access is watched while this runs, so nobody gets an answer after losing it.
      await client.sent();
      return true;
    } catch {
      const type = typeOf(message);
      const known = typeof type === 'string' && Object.hasOwn(HOST_RULES, type);
      log.info('workbench', 'message refused', { type: known ? type : 'unknown' });
      const why = refusalFor(message);
      if (why && !ended) queue.send(why);
      return false;
    } finally {
      answered?.();
    }
  }

  async function call(
    id: string,
    name: string,
    args: unknown[],
    files: Files,
    holds: Outbound['holds'],
  ) {
    let left = () => {};
    const outbound: Outbound = {
      holds,
      sent: new Promise<void>((resolve) => {
        left = resolve;
      }),
    };
    try {
      await answered(id, name, args, files, outbound);
    } finally {
      left();
    }
  }

  async function answered(
    id: string,
    name: string,
    args: unknown[],
    files: Files,
    outbound: Outbound,
  ) {
    let answer: object;
    try {
      const value = await limited(name, args, () => client.call(name, args, files, outbound));
      // JSON leaves out `undefined`, and an answer without its value is not one.
      answer = { id, ok: true, value: value ?? null };
    } catch (error) {
      answer = { id, ok: false, error: codeOf(error) };
    }
    if (!ended && (await send(JSON.stringify(answer))) === 'too-large')
      await send(JSON.stringify({ id, ok: false, error: 'limit' satisfies NetworkErrorCode }));
  }

  return {
    /** Returns at once: the channel waits for it before the next message, which may be the cancel of this one. */
    async handle(frame, _who, files, hold) {
      if (ended || frame.kind !== 'workbench') return;
      const { body } = frame;
      hold(
        'post' in body
          ? post(body.post, files)
          : call(body.id, body.call, body.args, files, (sessions) => hold.sessions?.(sessions)),
      );
    },
    /** Every request asks access again, and one that lost it closes the channel in accept.ts. */
    restrict() {},
    dispose() {
      ended = true;
      queue.close();
      client.close();
    },
  };
}
