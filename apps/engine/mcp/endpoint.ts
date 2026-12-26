import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { type Result, toolError } from '@conduit/workspace/conduit-mcp/types';
import type { TokenRecord } from '@conduit/workspace/contracts/session-identity';
import type { LaunchIds } from '@conduit/workspace/contracts/terminal-runtime';
import { LineReader } from '@conduit/workspace/line-reader';
import type { EndpointConnection, McpEndpoint } from '../conduit-mcp/host';
import {
  HOOK_POST_MAX_BYTES,
  type HookAck,
  type HookEvent,
  type HookPost,
  type SessionContextReply,
  type SessionContextRequest,
} from '../contracts/hook-protocol';
import type { TokenRows, TokenStorePort } from '../contracts/server-ports';
import {
  parseShimHello,
  RESUME_NOTIFICATION,
  SHIM_HELLO_MAX_BYTES,
  type ShimHello,
  type ShimResume,
  type ShimWelcome,
} from '../contracts/shim-protocol';

/** As v0.51's endpoint: bounds one relayed line so a stray client can't grow the server. */
const INBOUND_LINE_MAX_BYTES = 4 * 1024 * 1024;
/** How long close() waits for queued replies to flush before destroying the socket anyway. */
const CLOSE_FLUSH_MS = 2_000;
/**
 * The id of the cached initialize replayed for a resume. Its reply is swallowed: the client already
 * has its one initialize response (C6 RESUME_NOTIFICATION).
 */
const RESUME_INIT_ID = '\u0000conduit-resume';
const RESUME_LINE = JSON.stringify({ jsonrpc: '2.0', method: RESUME_NOTIFICATION });

export type EndpointLog = Record<
  'debug' | 'warn',
  (scope: string, message: string, data?: Record<string, unknown>) => void
>;

const isPipe = (p: string) => p.startsWith('\\\\.\\pipe\\') || p.startsWith('//./pipe/');
const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');

function liveRow(token: string, rows: TokenRows): TokenRecord | undefined {
  if (rows.state !== 'loaded') return undefined;
  const hash = sha256(token);
  return rows.rows.find((r) => r.sha256 === hash && r.state !== 'superseded');
}

/**
 * `unknown_token` ends a shim's retries for good, so it follows only a clean load (D21). A missing
 * file with a token presented can only mean the file was lost: every Conduit launch reserved its row
 * on disk before it ran.
 */
function welcomeFor(hello: { token: string | null }, rows: TokenRows): ShimWelcome {
  if (rows.state === 'unreadable') return { conduit: 2, ok: false, reason: 'draining' };
  if (hello.token === null) return { conduit: 2, ok: true };
  if (rows.state === 'missing') return { conduit: 2, ok: false, reason: 'draining' };
  return liveRow(hello.token, rows)
    ? { conduit: 2, ok: true }
    : { conduit: 2, ok: false, reason: 'unknown_token' };
}

const HOOK_LINE_PREFIX = '{"conduitHook"';
const HOOK_POSTS_PER_MINUTE = 600;
const MINUTE_MS = 60_000;

export interface HookLimiter {
  check(sessionId: string): { allowed: boolean; firstExcessThisMinute: boolean };
  size(): number;
}

// see plan review S2: keyed by the live session, so the map is bounded by live sessions
export function createHookLimiter(now: () => number): HookLimiter {
  let minute = -1;
  const counts = new Map<string, number>();
  const warned = new Set<string>();
  return {
    check(sessionId) {
      const current = Math.floor(now() / MINUTE_MS);
      if (current !== minute) {
        minute = current;
        counts.clear();
        warned.clear();
      }
      const count = (counts.get(sessionId) ?? 0) + 1;
      counts.set(sessionId, count);
      if (count <= HOOK_POSTS_PER_MINUTE) return { allowed: true, firstExcessThisMinute: false };
      const firstExcessThisMinute = !warned.has(sessionId);
      warned.add(sessionId);
      return { allowed: false, firstExcessThisMinute };
    },
    size: () => counts.size,
  };
}

/**
 * Reads a first line's kind from its leading whitespace and its first characters only, so it can be
 * capped while it streams. A hook post must show its prefix within the hello cap.
 */
function firstLineKind(
  state: { lead: number; sig: string },
  text: string,
): 'hook' | 'hello' | undefined {
  for (const ch of text) {
    if (state.sig === '' && (ch === ' ' || ch === '\t' || ch === '\r')) {
      state.lead += 1;
      if (state.lead >= SHIM_HELLO_MAX_BYTES) return 'hello';
      continue;
    }
    if (ch === '\n') return 'hello';
    state.sig += ch;
    if (!HOOK_LINE_PREFIX.startsWith(state.sig)) return 'hello';
    if (state.sig.length === HOOK_LINE_PREFIX.length)
      return state.lead + HOOK_LINE_PREFIX.length <= SHIM_HELLO_MAX_BYTES ? 'hook' : 'hello';
  }
  return undefined;
}

const HOOK_EVENTS: Record<HookEvent, true> = {
  SessionStart: true,
  StopFailure: true,
  UserPromptSubmit: true,
  Stop: true,
  Notification: true,
  StatusLine: true,
  PostToolUse: true,
  PostToolUseFailure: true,
};
const isHookEvent = (v: unknown): v is HookEvent =>
  typeof v === 'string' && Object.hasOwn(HOOK_EVENTS, v);

const ack = (ok: boolean): HookAck => ({ conduitHook: 1, ok });

function parseHookPost(obj: Record<string, unknown>): HookPost | null {
  const { token, event } = obj;
  if (typeof token !== 'string' || !isHookEvent(event)) return null;
  return { conduitHook: 1, token, event, payload: obj.payload };
}

function parseSessionContext(obj: Record<string, unknown>): SessionContextRequest | null {
  const { conduitHook, token, cli, source, mode, conversationId, payload } = obj;
  if (conduitHook !== 2 || typeof token !== 'string') return null;
  if (cli !== 'claude' && cli !== 'codex') return null;
  if (source !== 'startup' && source !== 'resume' && source !== 'compact') return null;
  if (mode !== 'launch' && mode !== 'global') return null;
  if (typeof conversationId !== 'string' || !conversationId || conversationId.length > 128)
    return null;
  return {
    conduitHook,
    token,
    event: 'session-context',
    cli,
    source,
    mode,
    conversationId,
    payload,
  };
}

const parseObject = (line: string): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(line);
    return typeof v === 'object' && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};
const isInitializedNotification = (line: string): boolean => {
  const msg = parseObject(line);
  return msg !== null && !('id' in msg) && msg.method === 'notifications/initialized';
};
const isResumeReply = (line: string): boolean =>
  line.includes('conduit-resume') && parseObject(line)?.id === RESUME_INIT_ID;

/**
 * The local endpoint every shim dials (C6, server side). The first line is the hello; a gen-2 hello
 * is answered with a welcome line, a gen-1 one with none. Each later line is one JSON-RPC message for
 * the host. A resume replays the client's cached initialize into the host, so the host initializes
 * and binds the connection as it would a fresh one, and no second initialize response reaches the
 * client.
 */
export function createShimEndpoint(opts: {
  path: string;
  onConnection(conn: EndpointConnection): void;
  onHook?: (sessionId: string, post: HookPost, ids: LaunchIds) => void;
  onSessionContext?: (row: TokenRecord, request: SessionContextRequest) => string | null;
  log: EndpointLog;
  tokens: Pick<TokenStorePort, 'rows'>;
  closeFlushMs?: number;
  now?: () => number;
  hookLimiter?: HookLimiter;
}): McpEndpoint {
  const closeFlushMs = opts.closeFlushMs ?? CLOSE_FLUSH_MS;
  const sockets = new Set<net.Socket>();
  let nextId = 1;
  const limiter = opts.hookLimiter ?? createHookLimiter(opts.now ?? (() => Date.now()));

  const accept = (socket: net.Socket) => {
    sockets.add(socket);
    const id = nextId++;
    let deliver: ((line: string) => void) | undefined;
    const closeCbs: Array<() => void> = [];
    // A repeat close() while flushing would find the socket unwritable and destroy it early.
    let closing = false;

    const write = (line: string) => {
      if (socket.writable) socket.write(`${line}\n`);
    };
    const drop = (why: string) => {
      opts.log.debug('conduit-mcp', 'endpoint connection dropped', { id, why });
      socket.destroy();
    };
    const close = () => {
      // destroy() alone drops queued writes: replies sent just before close would be lost.
      if (closing) return;
      closing = true;
      if (!socket.writable) {
        socket.destroy();
        return;
      }
      const bound = setTimeout(() => socket.destroy(), closeFlushMs);
      socket.once('close', () => clearTimeout(bound));
      socket.end(() => socket.destroy());
    };

    const open = (hello: ShimHello) => {
      const lineCbs: Array<(l: string) => void> = [];
      const toHost = (l: string) => {
        for (const cb of lineCbs) cb(l);
      };
      const resume: ShimResume | null = hello.conduit === 2 ? hello.resume : null;
      let swallowing = false;
      let awaitingInitialized = resume !== null && !resume.initialized;
      const replay = () => {
        if (!resume) return;
        swallowing = true;
        toHost(
          JSON.stringify({
            jsonrpc: '2.0',
            id: RESUME_INIT_ID,
            method: 'initialize',
            params: resume.initialize,
          }),
        );
      };
      opts.onConnection({
        id,
        token: hello.token,
        send(line) {
          if (swallowing && isResumeReply(line)) {
            swallowing = false;
            if (parseObject(line)?.error !== undefined)
              opts.log.warn('conduit-mcp', 'replayed initialize refused', { id, reply: line });
            // After the host has initialized the connection: the refetch must see its tools.
            write(RESUME_LINE);
            return;
          }
          write(line);
        },
        onLine: (cb) => lineCbs.push(cb),
        onClose: (cb) => closeCbs.push(cb),
        close,
      });
      deliver = (l) => {
        if (awaitingInitialized && isInitializedNotification(l)) {
          awaitingInitialized = false;
          replay();
        }
        toHost(l);
      };
      if (resume?.initialized) replay();
    };

    const onHookPost = (obj: Record<string, unknown>) => {
      const post = parseHookPost(obj);
      const row = post ? liveRow(post.token, opts.tokens.rows()) : undefined;
      if (!post || !row) {
        opts.log.debug('conduit-mcp', 'hook post refused', { id });
        write(JSON.stringify(ack(false)));
        return close();
      }
      const verdict = limiter.check(row.sessionId);
      if (!verdict.allowed) {
        if (verdict.firstExcessThisMinute) {
          opts.log.warn('conduit-mcp', 'hook posts throttled for this session this minute', {
            limit: HOOK_POSTS_PER_MINUTE,
          });
        }
        write(JSON.stringify(ack(false)));
        return close();
      }
      opts.onHook?.(row.sessionId, post, { generation: row.generation, launchId: row.launchId });
      write(JSON.stringify(ack(true)));
      close();
    };

    const onHello = (line: string) => {
      const obj = parseObject(line);
      if (obj?.event === 'session-context' && 'conduitHook' in obj) {
        const request = parseSessionContext(obj);
        const row = request && liveRow(request.token, opts.tokens.rows());
        const context =
          request && row && limiter.check(row.sessionId).allowed
            ? (opts.onSessionContext?.(row, request) ?? null)
            : null;
        const reply: SessionContextReply =
          context !== null
            ? { conduitHook: 2, context }
            : {
                conduitHook: 2,
                context: null,
                reason: !request ? 'version_mismatch' : !row ? 'unknown_token' : 'nested_cli',
              };
        write(JSON.stringify(reply));
        return close();
      }
      if (obj?.conduitHook === 1) return onHookPost(obj);
      const parsed = parseShimHello(line);
      if (!parsed) return drop('malformed hello');
      if (!parsed.ok) {
        write(JSON.stringify({ conduit: 2, ok: false, reason: parsed.reason }));
        return close();
      }
      const { hello } = parsed;
      if (hello.conduit === 2) {
        const welcome = welcomeFor(hello, opts.tokens.rows());
        write(JSON.stringify(welcome));
        if (!welcome.ok) return close();
      }
      open(hello);
    };

    const first = { lead: 0, sig: '' };
    let lineKind: 'hook' | 'hello' | undefined;
    const reader = new LineReader(
      () =>
        deliver
          ? INBOUND_LINE_MAX_BYTES
          : lineKind === 'hello'
            ? SHIM_HELLO_MAX_BYTES
            : HOOK_POST_MAX_BYTES,
      (raw) => {
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
        if (deliver) deliver(line);
        else onHello(line);
      },
      () =>
        drop(
          deliver
            ? 'line too large'
            : lineKind === 'hook'
              ? 'hook post too large'
              : 'hello too large',
        ),
    );
    socket.on('data', (chunk: Buffer) => {
      if (!deliver && lineKind === undefined)
        lineKind = firstLineKind(first, chunk.toString('utf8'));
      // Nothing read after close() reaches the host.
      reader.write(chunk, () => socket.writable && !closing);
    });
    socket.on('error', (err) =>
      opts.log.debug('conduit-mcp', 'endpoint socket error', { id, err: String(err) }),
    );
    socket.on('close', () => {
      sockets.delete(socket);
      for (const cb of closeCbs) cb();
    });
  };

  const server = net.createServer(accept);

  return {
    async listen(): Promise<Result<void>> {
      if (!isPipe(opts.path)) {
        try {
          await fs.promises.mkdir(path.dirname(opts.path), { recursive: true });
          // A socket file left by a crashed server would make listen fail with EADDRINUSE.
          await fs.promises.rm(opts.path, { force: true });
        } catch (err) {
          opts.log.warn('conduit-mcp', 'endpoint path prep failed', { err: String(err) });
          return { ok: false, error: toolError('host_unavailable', 'endpoint path unusable') };
        }
      }
      return new Promise<Result<void>>((resolve) => {
        const onError = (err: NodeJS.ErrnoException) => {
          opts.log.warn('conduit-mcp', 'endpoint listen failed', { code: err.code });
          resolve({
            ok: false,
            error: toolError(
              'host_unavailable',
              `endpoint listen failed: ${err.code ?? err.message}`,
            ),
          });
        };
        server.once('error', onError);
        server.listen(opts.path, () => {
          server.off('error', onError);
          server.on('error', (err) =>
            opts.log.warn('conduit-mcp', 'endpoint server error', { err: String(err) }),
          );
          resolve({ ok: true, value: undefined });
        });
      });
    },
    close() {
      for (const s of sockets) s.destroy();
      if (!server.listening) return Promise.resolve();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
