import * as z from '@conduit/protocol/zod-mini';
import { networkErrorCode, sessionId, time } from './result';
import { agentCall } from './tasks';

export const channelKind = z.enum(['rpc', 'events', 'terminal', 'preview', 'localhost']);
export type ChannelKind = z.infer<typeof channelKind>;
const requestId = z.uuid();
const headers = z.record(z.string().check(z.maxLength(256)), z.string().check(z.maxLength(16_384)));
const base64 = z.base64();
const cells = {
  cols: z.int().check(z.gte(1), z.lte(1000)),
  rows: z.int().check(z.gte(1), z.lte(1000)),
};

/** `workbench` bodies stay `unknown` here: their types live in packages/workspace, which owns their checks. */
export const workbenchUp = z.union([
  z.strictObject({ post: z.unknown() }),
  z.strictObject({
    id: requestId,
    call: z.string().check(z.maxLength(64)),
    args: z.array(z.unknown()).check(z.maxLength(8)),
  }),
]);
export const workbenchDown = z.union([
  z.strictObject({ message: z.unknown() }),
  z.strictObject({ id: requestId, ok: z.literal(true), value: z.unknown() }),
  z.strictObject({ id: requestId, ok: z.literal(false), error: networkErrorCode }),
]);
export const agentUp = agentCall;
export const agentDown = z.union([
  z.strictObject({ id: requestId, ok: z.literal(true), value: z.unknown() }),
  z.strictObject({
    id: requestId,
    ok: z.literal(false),
    error: networkErrorCode,
    message: z.string().check(z.maxLength(2000)),
  }),
]);
export const eventsUp = z.strictObject({ cancel: z.literal(true) });
export const eventsDown = z.strictObject({ item: z.unknown() });

// The normal input path splits at this many UTF-16 code units, allowing for JSON escapes.
export const TERMINAL_INPUT_CHARS = 65_536;
export const terminalSubmitStatus = z.enum([
  'sent',
  'unavailable',
  'interrupted',
  'unknown',
  'needs_update',
]);
export type TerminalSubmitStatus = z.infer<typeof terminalSubmitStatus>;

export const terminalUp = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('attach'), ...cells }),
  z.strictObject({ t: z.literal('input'), data: z.string().check(z.maxLength(1024 * 1024)) }),
  z.strictObject({
    t: z.literal('submit'),
    requestId: z.int().check(z.positive()),
    data: z.string().check(z.minLength(1), z.maxLength(TERMINAL_INPUT_CHARS)),
  }),
  z.strictObject({ t: z.literal('resize'), ...cells }),
  z.strictObject({ t: z.literal('ask') }),
  z.strictObject({ t: z.literal('answer'), person: z.uuid(), allow: z.boolean() }),
  z.strictObject({ t: z.literal('take') }),
  z.strictObject({ t: z.literal('release') }),
]);
export const terminalDown = z.discriminatedUnion('t', [
  z.strictObject({
    t: z.literal('submitted'),
    requestId: z.int().check(z.positive()),
    status: terminalSubmitStatus,
  }),
  z.strictObject({ t: z.literal('snapshot'), data: z.string(), ...cells }),
  z.strictObject({ t: z.literal('output'), data: z.string() }),
  z.strictObject({ t: z.literal('size'), ...cells }),
  /** `you` says whether this client may type; `person` is null when nobody else has control. */
  z.strictObject({ t: z.literal('control'), person: z.nullable(z.uuid()), you: z.boolean() }),
  z.strictObject({ t: z.literal('asked'), person: z.uuid(), until: time }),
  z.strictObject({ t: z.literal('refused'), error: networkErrorCode }),
  z.strictObject({ t: z.literal('ended'), code: z.nullable(z.int()) }),
]);

export const previewUp = z.strictObject({
  id: requestId,
  path: z.string().check(z.maxLength(32_768)),
  range: z.optional(z.string().check(z.maxLength(128))),
});
export const httpDown = z.union([
  z.strictObject({
    id: requestId,
    status: z.int().check(z.gte(100), z.lte(599)),
    headers,
    // Its own list: cookies cannot be joined into one header value.
    setCookie: z.optional(z.array(z.string().check(z.maxLength(16_384))).check(z.maxLength(64))),
  }),
  z.strictObject({ id: requestId, body: base64, more: z.boolean() }),
  z.strictObject({ id: requestId, error: networkErrorCode }),
]);
const wsData = z.strictObject({
  t: z.literal('ws-data'),
  id: requestId,
  data: z.string(),
  binary: z.boolean(),
});
const wsClose = z.strictObject({
  t: z.literal('ws-close'),
  id: requestId,
  code: z.int().check(z.gte(1000), z.lte(4999)),
  /** A close frame has room for 123 bytes. */
  reason: z.optional(z.string().check(z.maxLength(123))),
});
/** Until this arrives the socket is connecting; a `ws-close` before it means it never opened. */
const wsOpened = z.strictObject({
  t: z.literal('ws-opened'),
  id: requestId,
  protocol: z.string().check(z.maxLength(256)),
});
export const localhostUp = z.discriminatedUnion('t', [
  z.strictObject({
    t: z.literal('http'),
    id: requestId,
    method: z.string().check(z.regex(/^[A-Z]{1,16}$/)),
    path: z.string().check(z.startsWith('/'), z.maxLength(32_768)),
    headers,
  }),
  z.strictObject({ t: z.literal('http-body'), id: requestId, body: base64, more: z.boolean() }),
  /** Nobody waits for this answer any more. */
  z.strictObject({ t: z.literal('http-cancel'), id: requestId }),
  z.strictObject({
    t: z.literal('ws-open'),
    id: requestId,
    path: z.string().check(z.startsWith('/'), z.maxLength(32_768)),
    protocols: z.array(z.string().check(z.maxLength(256))).check(z.maxLength(16)),
    cookie: z.optional(z.string().check(z.maxLength(16_384))),
  }),
  wsData,
  wsClose,
]);
export const localhostDown = z.union([httpDown, wsOpened, wsData, wsClose]);

/** The name a channel is opened with. `events` names a stream an rpc call returned; `preview` its token. */
export const channelName = {
  rpc: z.enum(['workbench', 'agent']),
  events: z.uuid(),
  terminal: sessionId,
  preview: z.string().check(z.regex(/^[A-Za-z0-9_-]{16,128}$/)),
  localhost: z.string().check(z.regex(/^[A-Za-z0-9_-]{1,128}\/[0-9]{1,5}$/)),
} as const satisfies Record<ChannelKind, z.ZodMiniType>;
