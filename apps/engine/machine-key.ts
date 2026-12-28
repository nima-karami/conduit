import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, linkSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

const KEY_BYTES = 32;

/** Made once for each machine and kept in the profile, which no other person's request can read. */
export function machineKey(file: string): Buffer {
  const found = existsSync(file) ? readFileSync(file) : null;
  if (found?.length === KEY_BYTES) return found;
  // Written beside it and moved into place whole: half a key could be guessed, or never open again.
  const temp = `${file}.${randomUUID()}`;
  try {
    writeFileSync(temp, randomBytes(KEY_BYTES), { mode: 0o600, flag: 'wx', flush: true });
    if (found) renameSync(temp, file);
    else linkSync(temp, file);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  } finally {
    rmSync(temp, { force: true });
  }
  return readFileSync(file);
}
