import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { createQuietStore } from './quiet-store';

function store(text?: string) {
  const file = path.join(testTempDir('quiet-store'), 'quiet.json');
  if (text !== undefined) fs.writeFileSync(file, text);
  const warn = vi.fn();
  const made = createQuietStore({
    file,
    now: () => 1_000,
    setTimer: () => 0,
    clearTimer: () => {},
    changed: () => {},
    warn,
  });
  made.load();
  return { made, file, warn };
}

it.each([
  ['a newer version wrote', JSON.stringify({ version: 2, sessions: { s1: 'muted' } })],
  ['is too large to read', JSON.stringify({ version: 1, pad: 'x'.repeat(3e5) })],
])('never writes over a file that %s', (_, text) => {
  const { made, file } = store(text);
  expect(made.set('sessions', 's2', 'muted')).toBe(true);
  expect(made.state().sessions).toEqual({ s2: 'muted' });
  expect(fs.readFileSync(file, 'utf8')).toBe(text);
});

it('takes one more than the most it keeps, and lets the oldest go', () => {
  const { made } = store();
  for (let i = 0; i < 1000; i++) made.set('sessions', `s${i}`, 'muted');
  made.set('sessions', 's0', 'muted');
  expect(made.set('sessions', 'new', 'muted')).toBe(true);
  const { sessions } = made.state();
  expect(Object.keys(sessions)).toHaveLength(1000);
  expect(sessions).toMatchObject({ s0: 'muted', new: 'muted' });
  expect(sessions).not.toHaveProperty('s1');
});

it('writes anew over a file that was read and is damaged', () => {
  const { made, file } = store('{"version":1,');
  made.set('sessions', 's2', 'muted');
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ sessions: { s2: 'muted' } });
});

it('logs nothing of what a damaged file holds', () => {
  const { warn } = store('{"private-id":x}');
  expect(warn).toHaveBeenCalledOnce();
  const logged = warn.mock.calls.flat().map((part) => `${part} ${JSON.stringify(part)}`);
  expect(logged.join()).not.toContain('private-id');
});

it('drops a snooze whose time is over, saves that and says it changed', () => {
  const file = path.join(testTempDir('quiet-store'), 'quiet.json');
  let now = 1_000;
  let fire = () => {};
  const changed = vi.fn();
  const made = createQuietStore({
    file,
    now: () => now,
    setTimer: (fn) => {
      fire = fn;
      return 1;
    },
    clearTimer: () => {},
    changed,
    warn: vi.fn(),
  });
  made.load();
  made.set('sessions', 's1', 2_000);
  changed.mockClear();
  now = 2_000;
  fire();
  expect(changed).toHaveBeenCalledOnce();
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ sessions: {} });
});

it('looks at the clock at least once a minute, however long the snooze', () => {
  const waits: number[] = [];
  let fire = () => {};
  let now = 1_000;
  const changed = vi.fn();
  const made = createQuietStore({
    file: path.join(testTempDir('quiet-store'), 'quiet.json'),
    now: () => now,
    setTimer: (fn, ms) => {
      fire = fn;
      waits.push(ms);
      return 1;
    },
    clearTimer: () => {},
    changed,
    warn: vi.fn(),
  });
  made.set('sessions', 's1', now + 3_600_000);
  changed.mockClear();
  now += 60_000;
  fire();
  expect(changed).not.toHaveBeenCalled();
  // The computer slept through the hour: the next look ends it.
  now += 7_200_000;
  fire();
  expect(changed).toHaveBeenCalledOnce();
  expect(Math.max(...waits)).toBe(60_000);
});
