import { qualify } from '@conduit/workspace/contracts/machine-id';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTerminalControl } from './terminal-control';

const HERE = 'local-agent';
const THERE = qualify('0d9b7e0a-6a5f-4a39-9c38-0f2b6f0f7a11', 'agent');

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
function setup(id = THERE) {
  const send = vi.fn();
  const control = createTerminalControl(send);
  const is = (person: string | null, you = false) =>
    control.receive(id, { t: 'control', person, you });
  return { control, send, is, state: () => control.get(id) };
}

it('a key without control goes nowhere and points at the button', () => {
  const { control, is, state } = setup();
  expect(control.mayType(THERE, 'x')).toBe(true);
  is('sam');
  expect(control.mayType(THERE, 'x')).toBe(false);
  expect(state()?.missed).toBe(1);
  // The terminal's own answers and the wheel are no keys.
  expect(control.mayType(THERE, '\x1b[?1;2c')).toBe(false);
  expect(control.mayType(THERE, '\x1b[A', 'pointer')).toBe(false);
  expect(state()?.missed).toBe(1);
  is(null);
  expect(control.mayType(THERE, 'x')).toBe(false);
  is('me', true);
  expect(control.mayType(THERE, 'x')).toBe(true);
});
it('on this computer a key is enough while nobody else has control', () => {
  const { control, is, state } = setup(HERE);
  is(null);
  expect(control.mayType(HERE, 'x')).toBe(true);
  is('sam');
  expect(control.mayType(HERE, 'x')).toBe(false);
  expect(state()?.missed).toBe(1);
  is(null);
  expect(control.mayType(HERE, 'x')).toBe(true);
});
it('a request waits until it is granted, kept or taken back', () => {
  const { control, send, is, state } = setup();
  is('sam');
  control.take(THERE);
  expect(send).toHaveBeenLastCalledWith(THERE, { t: 'take' });
  expect(state()?.waiting).not.toBeNull();
  control.receive(THERE, { t: 'refused', error: 'controlled_by_other' });
  expect(state()).toMatchObject({ waiting: null, kept: 1 });

  control.take(THERE);
  control.release(THERE);
  expect(send).toHaveBeenLastCalledWith(THERE, { t: 'release' });
  expect(state()).toMatchObject({ waiting: null, kept: 1 });
  // Late, or about something else: it says nothing about a request.
  control.receive(THERE, { t: 'refused', error: 'controlled_by_other' });
  expect(state()?.kept).toBe(1);

  control.take(THERE);
  is('me', true);
  expect(state()).toMatchObject({ waiting: null, you: true });
  expect(vi.getTimerCount()).toBe(0);
});
it('a question goes away when it is over, taken back or granted, also with a wrong clock', () => {
  const { control, is, state } = setup();
  const asks = (person: string, until: number) =>
    control.receive(THERE, { t: 'asked', person, until });
  is('me', true);
  asks('sam', Date.now() + 30_000);
  asks('ana', Date.now() + 20_000);
  expect(state()?.asked.map((r) => r.person)).toEqual(['sam', 'ana']);
  vi.advanceTimersByTime(20_000);
  expect(state()?.asked.map((r) => r.person)).toEqual(['sam']);
  asks('sam', 0);
  expect(state()?.asked).toEqual([]);

  asks('sam', Date.now() - 3_600_000);
  expect(state()?.asked).toHaveLength(1);
  vi.advanceTimersByTime(30_000);
  expect(state()?.asked).toEqual([]);

  asks('sam', Date.now() + 3_600_000);
  is('sam');
  expect(state()?.asked).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});
it('forgets a terminal that ended or can no longer be reached', () => {
  const { control, is, state } = setup();
  is('sam');
  control.receive(THERE, { t: 'refused', error: 'machine_offline' });
  expect(state()).toBeUndefined();
  is('sam');
  control.receive(THERE, { t: 'ended', code: 0 });
  expect(state()).toBeUndefined();
});

it('only offers a size claim on another machine while this window holds control', () => {
  const { control, is } = setup();
  expect(control.needsControl(THERE)).toBe(true);
  is('me', true);
  expect(control.needsControl(THERE)).toBe(false);
  control.receive(THERE, { t: 'ended', code: 0 });
  expect(control.needsControl(THERE)).toBe(true);
  expect(control.needsControl(HERE)).toBe(false);
});

it('the local clock is authoritative for an expired Desktop question', () => {
  const { control, is, state } = setup(HERE);
  is('me', true);
  control.receive(HERE, { t: 'asked', person: 'sam', until: Date.now() + 2000 });
  expect(state()?.asked[0].until).toBe(Date.now() + 2000);
  vi.advanceTimersByTime(2000);
  control.receive(HERE, { t: 'asked', person: 'sam', until: Date.now() - 1 });
  expect(state()?.asked).toEqual([]);
});

it('keeps text that never arrived, through the loss of the connection, until it is discarded', () => {
  const { control, is } = setup();
  is('me', true);
  control.receive(THERE, { t: 'unsent', data: 'm-' });
  control.receive(THERE, { t: 'refused', error: 'machine_offline' });
  control.receive(THERE, { t: 'unsent', data: 'o' });
  expect(control.unsent(THERE)).toBe('m-o');
  control.forgetUnsent(THERE);
  expect(control.unsent(THERE)).toBe('');
});

it('sends kept text once, ahead of what is typed after it, and keeps it again if lost again', () => {
  const typed: string[] = [];
  const control = createTerminalControl(vi.fn(), (_, data) => typed.push(data));
  control.receive(HERE, { t: 'unsent', data: 'ls' });
  control.sendUnsent(HERE);
  control.sendUnsent(HERE);
  if (control.mayType(HERE, ' -a')) typed.push(' -a');
  expect(typed).toEqual(['ls', ' -a']);
  control.receive(HERE, { t: 'unsent', data: 'ls' });
  expect(control.unsent(HERE)).toBe('ls');
});

it('does not take kept text from somebody who may not type now', () => {
  const typed = vi.fn();
  const control = createTerminalControl(vi.fn(), typed);
  control.receive(THERE, { t: 'control', person: 'sam', you: false });
  control.receive(THERE, { t: 'unsent', data: 'ls' });
  control.sendUnsent(THERE);
  expect(typed).not.toHaveBeenCalled();
  expect(control.unsent(THERE)).toBe('ls');
});

it.each(['no_access', 'session_ended'] as const)('forgets kept text on %s', (error) => {
  const { control } = setup();
  control.receive(THERE, { t: 'unsent', data: 'ls' });
  control.receive(THERE, { t: 'refused', error });
  expect(control.unsent(THERE)).toBe('');
});
