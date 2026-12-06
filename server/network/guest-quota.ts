import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from '../../src/atomic-write';
import type { GuestReservation } from '../../src/conduit-mcp/remote-routing';
import { backUpCorrupt } from './corrupt-file';

const DAILY_BYTES = 1024 ** 3;
const MIN_FREE_BYTES = 2 * DAILY_BYTES;

type Usage = Record<string, Record<string, number>>;
const validDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day);
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const validUsage = (value: unknown): value is Record<string, number> =>
  record(value) &&
  Object.values(value).every((n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0);

function readUsage(file: string, log: (error: unknown) => void): Usage {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (record(raw)) {
    const entries: [string, Record<string, number>][] = [];
    const rows = Object.entries(raw);
    for (const [day, usage] of rows) {
      if (!validDay(day) || !validUsage(usage)) break;
      entries.push([day, usage]);
    }
    if (entries.length === rows.length) return Object.fromEntries(entries);
  }
  backUpCorrupt(file, fs.existsSync, fs.renameSync, (message, detail) =>
    log(new Error(`${message} (${detail.backup})`)),
  );
  return {};
}

function dayOf(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
function activeDays(now: number): [today: string, yesterday: string] {
  const date = new Date(now);
  const today = dayOf(date);
  date.setDate(date.getDate() - 1);
  return [today, dayOf(date)];
}
function keepActive(saved: Usage, days: [string, string]): Usage {
  return Object.fromEntries(days.flatMap((day) => (saved[day] ? [[day, saved[day]]] : [])));
}

export function guestQuota(
  file: string,
  freeBytes: () => number,
  now: () => number,
  onError: (error: unknown) => void,
) {
  let saved: Usage | undefined;
  const inFlight = new Map<string, number>();

  return (linkId: string, bytes: number, hasAttachments: boolean): GuestReservation => {
    try {
      if (hasAttachments && freeBytes() < MIN_FREE_BYTES)
        return { ok: false, reason: 'disk_floor' };
      const days = activeDays(now());
      const [day] = days;
      saved = keepActive(saved ?? readUsage(file, onError), days);
      const key = `${day}:${linkId}`;
      const used = saved[day]?.[linkId] ?? 0;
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
          if (!saved) return;
          const days = activeDays(now());
          saved = keepActive(saved, days);
          if (days.includes(day)) {
            const usage = saved[day] ?? {};
            saved[day] = { ...usage, [linkId]: (usage[linkId] ?? 0) + bytes };
          }
          try {
            fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
            atomicWriteFileSync(file, JSON.stringify(saved), fs, { mode: 0o600 });
          } catch (error) {
            onError(error);
          }
        },
      };
    } catch (error) {
      onError(error);
      return { ok: false, reason: 'unavailable' };
    }
  };
}
