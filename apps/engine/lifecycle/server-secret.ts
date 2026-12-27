import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { SERVER_SECRET_FILE } from '@conduit/workspace/server-secret';

/**
 * A new value every start, so a secret copied from an earlier run stops working. Moved into place
 * whole, so a reader never sees a half-written value.
 */
export function writeServerSecret(userData: string, io = fs): string {
  const secret = randomBytes(32).toString('base64url');
  // The app reads the old one as soon as the pipe accepts it, and Windows can refuse to replace a file that is read.
  atomicWriteFileSync(path.join(userData, SERVER_SECRET_FILE), secret, io, {
    mode: 0o600,
    retryLockedRename: true,
  });
  return secret;
}
