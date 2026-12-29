import type { WebviewToHost } from '@conduit/workspace/protocol';
import { afterEach, expect, it, vi } from 'vitest';
import { sendPersonMessage } from './person-message';

const { post, subscribe } = vi.hoisted(() => ({ post: vi.fn(), subscribe: vi.fn() }));
vi.mock('../bridge', () => ({ post, subscribe }));

afterEach(() => vi.resetAllMocks());

const to = { machine: crypto.randomUUID(), session: 'agent' };
const draft = { text: 'hello', message: crypto.randomUUID() };

it.each(['machine_offline', 'signed_out', 'limit', 'remote_off', 'no_access'] as const)(
  'keeps one message id and queues only on transport failure (%s)',
  async (error) => {
    subscribe.mockReturnValue(() => {});
    post.mockImplementation((message: WebviewToHost) => {
      if (message.type !== 'mcp:personMessage') throw Error('Unexpected command');
      const listener = subscribe.mock.calls.at(-1)?.[0];
      listener({
        type: 'mcp:personMessageResult',
        requestId: message.requestId,
        result: {
          ok: false,
          error,
          message: 'Could not deliver online',
        },
      });
    });
    const queue = vi.fn(async () => ({ ok: true as const, value: {} }));
    const expiresAt = Date.now() + 60000;
    const result = await sendPersonMessage(to, draft, [], expiresAt, queue);
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        command: { ...draft, op: 'send' },
      }),
    );
    if (error === 'no_access') {
      expect(queue).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: false, error });
    } else {
      expect(queue).toHaveBeenCalledExactlyOnceWith({
        to: to.machine,
        session: to.session,
        expiresAt,
        send: { ...draft, op: 'send' },
        parts: [],
      });
      expect(result).toEqual({ ok: true, value: { waiting: true } });
    }
  },
);
