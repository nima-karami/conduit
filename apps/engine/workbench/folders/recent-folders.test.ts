import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRecentFolders } from './recent-folders';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'conduit-recent-'));
  file = path.join(dir, 'recent-folders.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('keeps the latest ten for each person, newest first, without repeats', () => {
  const recent = createRecentFolders(file, () => {});
  for (let i = 0; i < 12; i++) recent.used('ana', `/work/${i}`);
  recent.used('ana', '/work/5');
  recent.used('ben', '/srv');
  expect(recent.of('ana')).toEqual([5, 11, 10, 9, 8, 7, 6, 4, 3, 2].map((n) => `/work/${n}`));
  expect(recent.of('ben')).toEqual(['/srv']);
  expect(recent.of('__proto__')).toEqual([]);
});

it('survives a restart', () => {
  createRecentFolders(file, () => {}).used('ana', '/work');
  expect(createRecentFolders(file, () => {}).of('ana')).toEqual(['/work']);
});

it.each(['{', '[]', '{"ana":"x"}', '{"ana":[1]}'])(
  'starts empty from a damaged file: %s',
  (text) => {
    writeFileSync(file, text);
    const recent = createRecentFolders(file, () => {});
    expect(recent.of('ana')).toEqual([]);
    recent.used('ana', '/work');
    expect(createRecentFolders(file, () => {}).of('ana')).toEqual(['/work']);
  },
);

it('is best effort: a list it can neither read nor write stops nobody, and the reason names no path', () => {
  mkdirSync(file);
  const failed = vi.fn();
  const recent = createRecentFolders(file, failed);
  expect(failed.mock.calls).toEqual([['EISDIR']]);
  recent.used('ana', '/work');
  expect(recent.of('ana')).toEqual(['/work']);
  expect(failed).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(failed.mock.calls)).not.toContain(dir);
});
