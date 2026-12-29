import { existsSync, mkdirSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { SERVER_FILE_VERSION } from '@conduit/workspace/contracts/session-identity';

const FILE = 'stopped-all.json';

/**
 * Written before every terminal is stopped at once. The engine may be gone by then or end first, and the next one would
 * take them for lost.
 */
export function noteStoppedAll(userData: string): void {
  mkdirSync(userData, { recursive: true });
  atomicWriteFileSync(
    path.join(userData, FILE),
    `${JSON.stringify({ version: SERVER_FILE_VERSION[FILE] })}\n`,
  );
}

export const wasStoppedAll = (userData: string): boolean => existsSync(path.join(userData, FILE));

/** The engine knows by now what still runs. */
export const forgetStoppedAll = (userData: string): void =>
  rmSync(path.join(userData, FILE), { force: true });
