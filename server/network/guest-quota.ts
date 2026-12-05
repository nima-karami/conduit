import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from '../../src/atomic-write';

const DAILY_BYTES = 1024 ** 3;
const MIN_FREE_BYTES = 2 * DAILY_BYTES;

export function guestQuota(file: string, freeBytes: () => number, now: () => number) {
  let saved: { day: string; usage: Record<string, number> } | undefined;
  return (linkId: string, bytes: number, hasAttachments: boolean) => {
    try {
      if (hasAttachments && freeBytes() < MIN_FREE_BYTES) return 'disk_floor';
      if (!saved) {
        try {
          saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      const day = new Date(now()).toISOString().slice(0, 10);
      const usage = saved?.day === day ? saved.usage : {};
      const used = usage[linkId] ?? 0;
      if (!Number.isSafeInteger(used) || used < 0 || used + bytes > DAILY_BYTES)
        return 'daily_bytes';
      const next = { day, usage: { ...usage, [linkId]: used + bytes } };
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      atomicWriteFileSync(file, JSON.stringify(next), fs, { mode: 0o600 });
      saved = next;
      return null;
    } catch {
      // A quota whose baseline or free space is unknown cannot admit more guest bytes.
      return 'quota_unavailable';
    }
  };
}
