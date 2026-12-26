import { createHash } from 'node:crypto';
import * as net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EndpointConnection, McpEndpoint } from '../../../apps/engine/conduit-mcp/host';
import type { HookPost } from '../../../apps/engine/contracts/hook-protocol';
import { HOOK_POST_MAX_BYTES } from '../../../apps/engine/contracts/hook-protocol';
import type { TokenRows } from '../../../apps/engine/contracts/server-ports';
import {
  createHookLimiter,
  createShimEndpoint,
  type HookLimiter,
} from '../../../apps/engine/mcp/endpoint';
import type { TokenRecord } from '../../../packages/workspace/contracts/session-identity';
import { onLines } from '../../helpers/line-socket';
import { testEndpoint } from '../../helpers/test-endpoint';

const TOKEN = 'tok_3f9a1c';
const ACK_OK = '{"conduitHook":1,"ok":true}';
const ACK_REFUSED = '{"conduitHook":1,"ok":false}';

const row = (token: string, state: TokenRecord['state'] = 'live'): TokenRecord => ({
  sessionId: 's1',
  sha256: createHash('sha256').update(token).digest('hex'),
  generation: 1,
  launchId: 'a'.repeat(32),
  state,
  hcAddress: 'hc:1',
  createdAt: '2026-11-13T00:00:00.000Z',
});
const live = (): TokenRows => ({ state: 'loaded', rows: [row(TOKEN)] });

const hookLine = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    conduitHook: 1,
    token: TOKEN,
    event: 'StopFailure',
    payload: { error: 'rate_limit' },
    ...over,
  });

const endpoints: McpEndpoint[] = [];
const sockets: net.Socket[] = [];
afterEach(async () => {
  drops.length = 0;
  warnings.length = 0;
  for (const s of sockets.splice(0)) s.destroy();
  for (const e of endpoints.splice(0)) await e.close();
});

const drops: string[] = [];
const warnings: string[] = [];
const dropLog = {
  debug: (_scope: string, message: string, data?: Record<string, unknown>) => {
    if (message === 'endpoint connection dropped') drops.push(String(data?.why));
  },
  warn: (_scope: string, message: string) => {
    warnings.push(message);
  },
};

async function serve(
  rows: () => TokenRows,
  opts: { now?: () => number; hookLimiter?: HookLimiter } = {},
) {
  const p = testEndpoint();
  const onHook = vi.fn((_sessionId: string, _post: HookPost) => undefined);
  const conns: EndpointConnection[] = [];
  const ep = createShimEndpoint({
    path: p,
    log: dropLog,
    tokens: { rows },
    onHook,
    now: opts.now,
    hookLimiter: opts.hookLimiter,
    onConnection: (c) => {
      conns.push(c);
    },
  });
  endpoints.push(ep);
  expect((await ep.listen()).ok).toBe(true);
  return { p, onHook, conns };
}

function dial(p: string) {
  const socket = net.connect(p);
  sockets.push(socket);
  const got: string[] = [];
  const closed = new Promise<void>((resolve) => {
    socket.on('close', () => resolve());
  });
  socket.on('error', () => undefined);
  onLines(socket, (l) => got.push(l));
  return { write: (l: string) => socket.write(`${l}\n`), got, closed };
}

describe('hook posts on the MCP endpoint', () => {
  it('a known token → onHook with its session and the post, then an ok ack and close', async () => {
    const { p, onHook } = await serve(live);
    const d = dial(p);
    d.write(hookLine());
    await d.closed;
    expect(d.got).toEqual([ACK_OK]);
    expect(onHook).toHaveBeenCalledTimes(1);
    expect(onHook).toHaveBeenCalledWith(
      's1',
      {
        conduitHook: 1,
        token: TOKEN,
        event: 'StopFailure',
        payload: { error: 'rate_limit' },
      },
      { generation: 1, launchId: 'a'.repeat(32) },
    );
  });

  it('a PostToolUse post is allowed by the endpoint', async () => {
    const { p, onHook } = await serve(live);
    const d = dial(p);
    d.write(hookLine({ event: 'PostToolUse', payload: { tool_name: 'Bash' } }));
    await d.closed;
    expect(d.got).toEqual([ACK_OK]);
    expect(onHook).toHaveBeenCalledWith(
      's1',
      {
        conduitHook: 1,
        token: TOKEN,
        event: 'PostToolUse',
        payload: { tool_name: 'Bash' },
      },
      { generation: 1, launchId: 'a'.repeat(32) },
    );
  });

  it('a PostToolUseFailure post is allowed by the endpoint', async () => {
    const { p, onHook } = await serve(live);
    const d = dial(p);
    d.write(hookLine({ event: 'PostToolUseFailure', payload: { tool_name: 'Bash' } }));
    await d.closed;
    expect(d.got).toEqual([ACK_OK]);
    expect(onHook).toHaveBeenCalledWith(
      's1',
      {
        conduitHook: 1,
        token: TOKEN,
        event: 'PostToolUseFailure',
        payload: { tool_name: 'Bash' },
      },
      { generation: 1, launchId: 'a'.repeat(32) },
    );
  });

  it('passes authenticated launch IDs to a SessionStart observer', async () => {
    const { p, onHook } = await serve(live);
    const d = dial(p);
    const payload = { session_id: 'conversation', generation: 99, launchId: 'spoofed' };
    d.write(hookLine({ event: 'SessionStart', payload }));
    await d.closed;
    expect(d.got).toEqual([ACK_OK]);
    expect(onHook).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ event: 'SessionStart', payload }),
      { generation: 1, launchId: 'a'.repeat(32) },
    );
  });

  it('an unknown token → ok:false, no onHook', async () => {
    const { p, onHook } = await serve(live);
    const d = dial(p);
    d.write(hookLine({ token: 'tok_someone_else' }));
    await d.closed;
    expect(d.got).toEqual([ACK_REFUSED]);
    expect(onHook).not.toHaveBeenCalled();
  });

  it('a superseded token → ok:false, no onHook', async () => {
    const { p, onHook } = await serve(() => ({
      state: 'loaded',
      rows: [row(TOKEN, 'superseded')],
    }));
    const d = dial(p);
    d.write(hookLine());
    await d.closed;
    expect(d.got).toEqual([ACK_REFUSED]);
    expect(onHook).not.toHaveBeenCalled();
  });

  it('a draining store (unreadable) → ok:false, no onHook', async () => {
    const { p, onHook } = await serve(() => ({ state: 'unreadable' }));
    const d = dial(p);
    d.write(hookLine());
    await d.closed;
    expect(d.got).toEqual([ACK_REFUSED]);
    expect(onHook).not.toHaveBeenCalled();
  });

  it('a post with no token, or an unknown event → ok:false, no onHook', async () => {
    const { p, onHook } = await serve(live);
    const noToken = dial(p);
    noToken.write(hookLine({ token: undefined }));
    await noToken.closed;
    const badEvent = dial(p);
    badEvent.write(hookLine({ event: 'Bogus' }));
    await badEvent.closed;
    expect(noToken.got).toEqual([ACK_REFUSED]);
    expect(badEvent.got).toEqual([ACK_REFUSED]);
    expect(onHook).not.toHaveBeenCalled();
  });

  it('an oversized hook line closes without an ack or onHook', async () => {
    const { p, onHook } = await serve(live);
    const d = dial(p);
    d.write(hookLine({ payload: 'x'.repeat(HOOK_POST_MAX_BYTES) }));
    await d.closed;
    expect(d.got).toEqual([]);
    expect(onHook).not.toHaveBeenCalled();
    expect(drops.at(-1)).toBe('hook post too large');
  });

  it('a normal C6 hello still gets its welcome and never reaches onHook', async () => {
    const { p, onHook, conns } = await serve(live);
    const d = dial(p);
    d.write(JSON.stringify({ conduit: 2, token: TOKEN, shim: 'test', resume: null }));
    await vi.waitFor(() => expect(d.got).toHaveLength(1));
    expect(d.got).toEqual(['{"conduit":2,"ok":true}']);
    expect(conns).toHaveLength(1);
    expect(onHook).not.toHaveBeenCalled();
  });

  it('a C6 hello over the 64 KiB hello limit is still refused', async () => {
    const { p, conns } = await serve(live);
    const d = dial(p);
    d.write(JSON.stringify({ conduit: 2, token: TOKEN, shim: 'x'.repeat(70_000), resume: null }));
    await d.closed;
    expect(d.got).toEqual([]);
    expect(conns).toHaveLength(0);
  });

  it('a hook post with leading whitespace is still a hook post', async () => {
    const { p, onHook } = await serve(live);
    const d = dial(p);
    d.write(`  \t${hookLine()}`);
    await d.closed;
    expect(d.got).toEqual([ACK_OK]);
    expect(onHook).toHaveBeenCalledTimes(1);
  });

  it('a hook post over 64 KiB and under the hook cap is still acked', async () => {
    const { p, onHook } = await serve(live);
    const d = dial(p);
    d.write(hookLine({ payload: 'x'.repeat(100_000) }));
    await d.closed;
    expect(d.got).toEqual([ACK_OK]);
    expect(onHook).toHaveBeenCalledTimes(1);
  });

  it('a prefix that ends past 64 KiB is capped as a hello, even under 64 KiB of whitespace', async () => {
    const { p, onHook } = await serve(live);
    const d = dial(p);
    d.write(`${' '.repeat(65_530)}${hookLine()}`);
    await d.closed;
    expect(d.got).toEqual([]);
    expect(onHook).not.toHaveBeenCalled();
    expect(drops.at(-1)).toBe('hello too large');
  });

  it('whitespace past 64 KiB before the hook prefix is capped as a hello', async () => {
    const { p, onHook } = await serve(live);
    const d = dial(p);
    d.write(`${' '.repeat(70_000)}${hookLine()}`);
    await d.closed;
    expect(d.got).toEqual([]);
    expect(onHook).not.toHaveBeenCalled();
    expect(drops.at(-1)).toBe('hello too large');
  });

  it('a C6 hello over 64 KiB is refused as too large, with or without leading whitespace', async () => {
    for (const lead of ['', '  ']) {
      const { p } = await serve(live);
      const d = dial(p);
      d.write(
        `${lead}${JSON.stringify({ conduit: 2, token: TOKEN, shim: 'x'.repeat(70_000), resume: null })}`,
      );
      await d.closed;
      expect(d.got).toEqual([]);
      expect(drops.at(-1)).toBe('hello too large');
    }
  });

  it('caps hook posts per session token at 600 a minute, warns once, and starts over on the next minute', async () => {
    let t = 1_000_000;
    const { p, onHook } = await serve(live, { now: () => t });
    // Batches of 100: a larger burst overruns the listen backlog before the endpoint sees it.
    const first: Array<ReturnType<typeof dial>> = [];
    for (let batch = 0; batch < 6; batch += 1) {
      const posts = Array.from({ length: 100 }, () => dial(p));
      for (const d of posts) d.write(hookLine());
      await Promise.all(posts.map((d) => d.closed));
      first.push(...posts);
    }
    expect(first.flatMap((d) => d.got)).toEqual(Array(600).fill(ACK_OK));
    const over = [dial(p), dial(p)];
    for (const d of over) d.write(hookLine());
    await Promise.all(over.map((d) => d.closed));
    expect(over.flatMap((d) => d.got)).toEqual([ACK_REFUSED, ACK_REFUSED]);
    expect(onHook).toHaveBeenCalledTimes(600);
    expect(warnings.filter((w) => w.includes('hook posts throttled'))).toHaveLength(1);
    t += 60_000;
    const next = dial(p);
    next.write(hookLine());
    await next.closed;
    expect(next.got).toEqual([ACK_OK]);
    expect(onHook).toHaveBeenCalledTimes(601);
  });

  it('an unknown token is refused without counting, so a flood of random tokens leaves the limiter empty', async () => {
    const limiter = createHookLimiter(() => 1_000_000);
    const { p, onHook } = await serve(live, { hookLimiter: limiter });
    for (let batch = 0; batch < 10; batch += 1) {
      const posts = Array.from({ length: 100 }, (_, i) => {
        const d = dial(p);
        d.write(hookLine({ token: `tok_random_${batch}_${i}_${Math.random()}` }));
        return d;
      });
      await Promise.all(posts.map((d) => d.closed));
      expect(posts.flatMap((d) => d.got)).toEqual(Array(100).fill(ACK_REFUSED));
    }
    expect(onHook).not.toHaveBeenCalled();
    expect(limiter.size()).toBe(0);
    const live1 = dial(p);
    live1.write(hookLine());
    await live1.closed;
    expect(live1.got).toEqual([ACK_OK]);
    expect(limiter.size()).toBe(1);
  });
});
