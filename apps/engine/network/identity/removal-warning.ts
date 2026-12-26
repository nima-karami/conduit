import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import type { LocalNetworkState } from '@conduit/workspace/contracts/local-network';
import { z } from 'zod';
import { checkWindowsStorage, ownerOnly } from '../private-storage';

const warningId = z.uuid();
const acknowledgment = z.strictObject({ id: warningId });

export function createRemovalWarning(dir: string) {
  const name = 'removal-warning';
  const file = join(dir, name);
  let unsaved: string | undefined;

  function flush() {
    if (process.platform === 'win32') return;
    const fd = openSync(dir, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  function checkParent() {
    ownerOnly(dir, true, 'identity');
    if (process.platform === 'win32') checkWindowsStorage(dir, [], 'identity');
  }

  function read() {
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (!entry) return null;
    ownerOnly(dir, true, 'identity');
    ownerOnly(file, false, 'identity');
    if (process.platform === 'win32') checkWindowsStorage(dir, [name], 'identity');
    if (entry.nlink !== 1 || entry.size !== 36) throw Error('Invalid removal warning file');
    return warningId.parse(readFileSync(file, 'utf8'));
  }

  return {
    mark() {
      const id = randomUUID();
      try {
        checkParent();
        atomicWriteFileSync(file, id, undefined, { mode: 0o600, syncData: true });
        flush();
        unsaved = undefined;
      } catch {
        // Failure to save the notice must never stop the person from erasing the keys.
        unsaved = id;
      }
    },
    state(state: LocalNetworkState): LocalNetworkState {
      let id: string | null;
      try {
        id = unsaved ?? read();
      } catch {
        // A read problem in the notice cannot keep the Engine offline.
        return state;
      }
      if (!id) return state;
      return state.state === 'signed_out'
        ? { ...state, removalFailed: true, removalWarning: id }
        : { ...state, removalWarning: id };
    },
    acknowledge(params: unknown) {
      const input = acknowledgment.safeParse(params);
      if (!input.success) return { ok: false, error: 'invalid' } as const;
      if ((unsaved ?? read()) === input.data.id) {
        if (lstatSync(file, { throwIfNoEntry: false })) {
          checkParent();
          rmSync(file, { force: true });
          flush();
        }
        unsaved = undefined;
      }
      return { ok: true, value: undefined } as const;
    },
  };
}
