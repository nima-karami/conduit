import * as z from 'zod';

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
  retryAt: z.int().nonnegative().optional(),
  current: z.unknown().optional(),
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
export const sessionId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const time = z.int().nonnegative();
export const name = z.string().trim().min(1).max(80);
export const compactJws = z
  .string()
  .max(256 * 1024)
  .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
/** An access snapshot can list thousands of grants, so it gets more room than other signed documents. */
export const SNAPSHOT_CHARS = 4 * 1024 * 1024;
export const snapshotJws = z
  .string()
  .max(SNAPSHOT_CHARS)
  .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
export const digest = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
