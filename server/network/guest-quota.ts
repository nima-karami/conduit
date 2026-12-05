import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from '../../src/atomic-write';
import type { GuestReservation } from '../../src/conduit-mcp/remote-routing';

const DAILY_BYTES = 1024 ** 3;
const MIN_FREE_BYTES = 2 * DAILY_BYTES;

interface Usage {
  day: string;
  usage: Record<string, number>;
}

function isUsage(value: unknown): value is Usage {
  return (
    typeof value === 'object' &&
    value !== null &&
    'day' in value &&
    typeof value.day === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value.day) &&
    'usage' in value &&
    typeof value.usage === 'object' &&
    value.usage !== null &&
    !Array.isArray(value.usage) &&
    Object.values(value.usage).every((n) => Number.isSafeInteger(n) && n >= 0)
  );
}

function readUsage(file: string): Usage | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (isUsage(raw)) return raw;
  const backup = path.join(path.dirname(file), 'guest-usage.corrupt.json');
  if (!fs.existsSync(backup)) fs.renameSync(file, backup);
  return null;
}

export function guestQuota(
  file: string,
  freeBytes: () => number,
  now: () => number,
  onWriteError?: (error: unknown) => void,
) {
  let saved: Usage | null | undefined;
  let newestDay = '';
  const inFlight = new Map<string, number>();

  return (linkId: string, bytes: number, hasAttachments: boolean): GuestReservation => {
    try {
      if (hasAttachments && freeBytes() < MIN_FREE_BYTES)
        return { ok: false, reason: 'disk_floor' };
      if (saved === undefined) saved = readUsage(file);
      const local = new Date(now());
      const two = (n: number) => String(n).padStart(2, '0');
      const observed = `${local.getFullYear()}-${two(local.getMonth() + 1)}-${two(local.getDate())}`;
      const day = [observed, newestDay, saved?.day ?? ''].sort()[2];
      newestDay = day;
      const key = `${day}:${linkId}`;
      const used = saved?.day === day ? (saved.usage[linkId] ?? 0) : 0;
      const pending = inFlight.get(key) ?? 0;
      if (used + pending + bytes > DAILY_BYTES) return { ok: false, reason: 'daily_bytes' };
      inFlight.set(key, pending + bytes);
      let held = true;

      const release = () => {
        if (!held) return;
        held = false;
        const remaining = (inFlight.get(key) ?? 0) - bytes;
        if (remaining > 0) inFlight.set(key, remaining);
        else inFlight.delete(key);
      };
      return {
        ok: true,
        release,
        commit() {
          if (!held) return;
          release();
          if (saved && saved.day > day) return;
          const usage = saved?.day === day ? saved.usage : {};
          saved = { day, usage: { ...usage, [linkId]: (usage[linkId] ?? 0) + bytes } };
          try {
            fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
            atomicWriteFileSync(file, JSON.stringify(saved), fs, { mode: 0o600 });
          } catch (error) {
            onWriteError?.(error);
          }
        },
      };
    } catch {
      // An unreadable ledger or filesystem cannot establish the guest's remaining allowance.
      return { ok: false, reason: 'unavailable' };
    }
  };
}
