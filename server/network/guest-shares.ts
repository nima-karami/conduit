import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from '../../src/atomic-write';
import type { GuestShareView } from '../../src/contracts/network-state';
import { printableName } from '../../src/network/addresses';

export function openGuestShares(file: string, onReadError?: (error: unknown) => void) {
  let shares: GuestShareView[] = [];
  let writable = true;
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(raw) || !raw.every(isShare)) throw new Error('Invalid guest shares file');
    shares = raw;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      if (!onReadError) throw error;
      onReadError(error);
      writable = false;
    }
  }

  const replace = (next: GuestShareView[]) => {
    if (!writable) throw new Error('Guest shares are unavailable while their file is unreadable');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    atomicWriteFileSync(file, JSON.stringify(next), fs, { mode: 0o600 });
    shares = next;
  };
  return {
    list: (linkId: string) => shares.filter((s) => s.linkId === linkId).map((s) => ({ ...s })),
    add(share: GuestShareView) {
      const existing = shares.find(
        (s) => s.linkId === share.linkId && s.sessionId === share.sessionId,
      );
      const saved = { ...share, createdAt: existing?.createdAt ?? share.createdAt };
      replace([...shares.filter((s) => s !== existing), saved]);
      return { ...saved };
    },
    prune(keep: (share: GuestShareView) => boolean) {
      const removed = shares.filter((s) => !keep({ ...s }));
      if (removed.length > 0) {
        const gone = new Set(removed);
        replace(shares.filter((s) => !gone.has(s)));
      }
      return removed;
    },
  };
}

function isShare(value: unknown): value is GuestShareView {
  return (
    typeof value === 'object' &&
    value !== null &&
    'linkId' in value &&
    typeof value.linkId === 'string' &&
    'sessionId' in value &&
    typeof value.sessionId === 'string' &&
    'label' in value &&
    typeof value.label === 'string' &&
    printableName(value.label, 256) &&
    'tasks' in value &&
    typeof value.tasks === 'boolean' &&
    'createdAt' in value &&
    typeof value.createdAt === 'string' &&
    Number.isFinite(Date.parse(value.createdAt))
  );
}
