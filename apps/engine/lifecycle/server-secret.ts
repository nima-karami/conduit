import { randomBytes, randomUUID } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SERVER_SECRET_FILE } from '@conduit/workspace/server-secret';

/**
 * A new value every start, so a secret copied from an earlier run stops working. Written to a
 * fresh temp file and renamed, so a reader never sees a half-written value.
 */
export function writeServerSecret(userData: string): string {
  const secret = randomBytes(32).toString('base64url');
  writeRecord(userData, SERVER_SECRET_FILE, secret);
  return secret;
}

function writeRecord(userData: string, file: string, value: string): void {
  const target = path.join(userData, file);
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, value, { mode: 0o600 });
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
