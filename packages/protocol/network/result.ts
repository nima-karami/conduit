import * as z from '@conduit/protocol/zod-mini';

export const networkErrorCode = z.enum([
  'signed_out',
  'no_access',
  'machine_offline',
  'remote_off',
  'machine_needs_update',
  'cloud_unreachable',
  'session_ended',
  'controlled_by_other',
  'would_loop',
  'chain_too_long',
  'task_required',
  'mailbox_full',
  'disk_full',
  'daily_limit',
  'timeout',
  'invalid',
  'conflict',
  'not_found',
  'limit',
  'stale',
  'expired',
]);
export type NetworkErrorCode = z.infer<typeof networkErrorCode>;
/**
 * What a failed call says. `passing`: nobody refused, so it is tried again. `slow`: it lasts until somebody does
 * something, so it is tried again now and then. `claim`: something is said to be gone, which only the directory or
 * an event can confirm. `answer`: about this one request, and the same request gets it again.
 */
type Failed = 'passing' | 'slow' | 'claim' | 'answer';
const failed: Record<NetworkErrorCode, Failed> = {
  machine_offline: 'passing',
  cloud_unreachable: 'passing',
  timeout: 'passing',
  limit: 'passing',
  stale: 'passing',
  expired: 'passing',
  // An admission that ended is refused like a device that was removed. The sign-in has its own word for that.
  signed_out: 'passing',
  machine_needs_update: 'slow',
  controlled_by_other: 'slow',
  mailbox_full: 'slow',
  disk_full: 'slow',
  daily_limit: 'slow',
  remote_off: 'claim',
  no_access: 'claim',
  session_ended: 'claim',
  not_found: 'claim',
  would_loop: 'answer',
  chain_too_long: 'answer',
  task_required: 'answer',
  invalid: 'answer',
  conflict: 'answer',
};
/**
 * A failed call never ends anything by itself: it changes what is shown, and is tried again. Only an authority
 * ends something: the state of the sign-in or its event, and the directory or an access event.
 */
export function finality(code: NetworkErrorCode, source: 'call' | 'authority'): Failed | 'final' {
  if (source === 'call') return failed[code];
  return failed[code] === 'claim' || code === 'signed_out' ? 'final' : failed[code];
}
/**
 * The end of a line never says that this person signed out: that arrives as an event of its own, and closes
 * everything. On a line it was an admission that ran out in a sleep, or a machine that left.
 */
export function lineEnd(code: NetworkErrorCode | null): NetworkErrorCode {
  return code === null || code === 'signed_out' ? 'machine_offline' : code;
}
/** `current` comes with `conflict`: the newer version of what the caller tried to save. */
export type NetworkFailure = {
  ok: false;
  error: NetworkErrorCode;
  retryAt?: number;
  current?: unknown;
};
export type NetworkResult<T> = { ok: true; value: T } | NetworkFailure;
export const networkFailure = z.strictObject({
  ok: z.literal(false),
  error: networkErrorCode,
  retryAt: z.optional(z.int().check(z.nonnegative())),
  current: z.optional(z.unknown()),
});
/** Every JSON answer is a NetworkResult. The status only helps proxies and logs; callers read `error`. */
export function httpStatus(result: NetworkResult<unknown>): number {
  if (result.ok) return 200;
  const statuses: Partial<Record<NetworkErrorCode, number>> = {
    invalid: 400,
    signed_out: 401,
    no_access: 403,
    not_found: 404,
    conflict: 409,
    stale: 409,
    expired: 410,
    mailbox_full: 413,
    limit: 429,
  };
  return statuses[result.error] ?? 503;
}

/** Cloud-made ids: people, networks, devices, spaces, grants, changes. */
export const id = z.uuid();
/** An engine's own session id. It is unique only beside its machine. */
export const sessionId = z.string().check(z.regex(/^[A-Za-z0-9_-]{1,128}$/));
export const time = z.int().check(z.nonnegative());
export const name = z.string().check(z.trim(), z.minLength(1), z.maxLength(80));
export const compactJws = z
  .string()
  .check(z.maxLength(256 * 1024), z.regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/));
/** An access snapshot can list thousands of grants, so it gets more room than other signed documents. */
export const SNAPSHOT_CHARS = 4 * 1024 * 1024;
export const snapshotJws = z
  .string()
  .check(z.maxLength(SNAPSHOT_CHARS), z.regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/));
export const digest = z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/));
