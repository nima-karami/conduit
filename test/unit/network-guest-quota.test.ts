import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { guestQuota } from '../../server/network/guest-quota';

const GB = 1024 ** 3;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'guest-quota-review-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function charge(result: ReturnType<ReturnType<typeof guestQuota>>) {
  if (!result.ok) return result.reason;
  result.commit();
  return null;
}

it('opens a new allowance on local midnight rather than UTC midnight', () => {
  vi.stubEnv('TZ', 'America/Toronto');
  let at = new Date(2026, 11, 5, 18).getTime();
  const admit = guestQuota(
    join(dir, 'usage.json'),
    () => 2 * GB,
    () => at,
    () => {},
  );
  expect(charge(admit('link-1', GB, false))).toBeNull();
  at = new Date(2026, 11, 5, 20).getTime();
  expect(charge(admit('link-1', 1, false))).toBe('daily_bytes');
  at = new Date(2026, 11, 6, 0).getTime();
  expect(charge(admit('link-1', GB, false))).toBeNull();
});

it('returns to the previous local-day allowance when the clock moves back', () => {
  let at = new Date(2026, 11, 5, 12).getTime();
  const admit = guestQuota(
    join(dir, 'usage.json'),
    () => 2 * GB,
    () => at,
    () => {},
  );
  expect(charge(admit('link-1', 10, false))).toBeNull();
  at = new Date(2026, 11, 6, 12).getTime();
  expect(charge(admit('link-1', GB, false))).toBeNull();
  at = new Date(2026, 11, 5, 12).getTime();
  expect(charge(admit('link-1', GB - 10, false))).toBeNull();
  expect(charge(admit('link-1', 1, false))).toBe('daily_bytes');
});

it('retries persisting the accumulated allowance on the next commit after a write failure', () => {
  const file = join(dir, 'usage.json');
  const error = vi.fn();
  const admit = guestQuota(
    file,
    () => 2 * GB,
    () => 0,
    error,
  );
  const first = admit('link-1', 10, false);
  mkdirSync(file);
  expect(charge(first)).toBeNull();
  expect(error).toHaveBeenCalledOnce();
  rmSync(file, { recursive: true });
  expect(charge(admit('link-1', 5, false))).toBeNull();
  expect(Object.values(JSON.parse(readFileSync(file, 'utf8')))).toEqual([{ 'link-1': 15 }]);
});

it('backs up an unsupported quota layout instead of reading it as usage', () => {
  const file = join(dir, 'usage.json');
  const at = new Date(2026, 11, 5, 12).getTime();
  const raw = JSON.stringify({ day: '2026-12-05', usage: { 'link-1': GB } });
  writeFileSync(file, raw);
  const log = vi.fn();
  const admit = guestQuota(
    file,
    () => 2 * GB,
    () => at,
    log,
  );
  expect(charge(admit('link-1', 1, false))).toBeNull();
  expect(log).toHaveBeenCalledOnce();
  expect(readFileSync(join(dir, 'usage.corrupt.json'), 'utf8')).toBe(raw);
});
