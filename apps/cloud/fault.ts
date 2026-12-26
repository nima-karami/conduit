import type { NetworkFailure } from '@conduit/protocol/network/result';

export function reportFault(error: unknown): NetworkFailure {
  const code = error instanceof Error && 'code' in error ? error.code : null;
  const known =
    typeof code === 'string' &&
    /^(MISSING_PROXY_ADDRESS|PROVIDER_API|TOKEN_EXCHANGE|ERR_SQLITE_ERROR|ERR_SQLITE_BUSY|EACCES|ENOSPC|ECONNREFUSED|ETIMEDOUT|ENOENT|EIO|ESOCKET|EAUTH|ECONNECTION)$/.test(
      code,
    );
  console.error(
    JSON.stringify({
      class:
        error instanceof TypeError
          ? 'TypeError'
          : error instanceof RangeError
            ? 'RangeError'
            : 'Error',
      code: known ? code : 'UNKNOWN',
    }),
  );
  return { ok: false, error: 'cloud_unreachable' };
}
