import { afterEach, expect, it, vi } from 'vitest';
import { createControl } from './control';

afterEach(() => {
  vi.useRealTimers();
});
function fixture() {
  vi.useFakeTimers();
  const asked = vi.fn();
  const changed = vi.fn();
  const over = vi.fn();
  const control = createControl({ owner: 'owner', asked, changed, over });
  const owner = { person: 'owner', device: 'a' },
    other = { person: 'guest', device: 'b' };
  control.attach(owner);
  control.attach(other);
  return { control, owner, other, asked, changed, over };
}
it('owner wins, a watcher needs approval, and a request expires in thirty seconds', () => {
  const { control, owner, other, asked } = fixture();
  expect(control.owns(owner)).toBe(true);
  expect(control.owns(other)).toBe(false);
  control.ask(other);
  expect(asked).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(30000);
  expect(control.answer(owner, 'guest', true)).toBe(false);
  control.ask(other);
  expect(control.answer(owner, 'guest', true)).toBe(true);
  expect(control.owns(other)).toBe(true);
  control.take(owner);
  expect(control.owns(owner)).toBe(true);
  control.close();
  expect(vi.getTimerCount()).toBe(0);
});
it('moves between personal devices and releases disconnected control at 30s', () => {
  const { control, owner } = fixture();
  const second = { person: owner.person, device: 'second' };
  control.attach(second);
  expect(control.owns(second)).toBe(false);
  control.take(second);
  expect(control.owns(owner)).toBe(false);
  control.disconnect(second);
  vi.advanceTimersByTime(29999);
  expect(control.current()).toBe(owner.person);
  vi.advanceTimersByTime(1);
  expect(control.current()).toBeNull();
  control.close();
});
it('a reconnect gets its own attachment and leaves no disconnect timer', () => {
  const { control, owner } = fixture();
  control.disconnect(owner);
  const next = { ...owner };
  control.attach(next);
  expect(control.owns(next)).toBe(true);
  expect(control.owns(owner)).toBe(false);
  control.disconnect(owner);
  vi.advanceTimersByTime(30001);
  expect(control.owns(next)).toBe(true);
  control.close();
});
it('limits 1000 asks with releases and keeps the cooldown across devices after refusal', () => {
  const { control, owner, other, asked } = fixture();
  for (let i = 0; i < 1000; i++) {
    control.ask(other);
    control.release(other);
  }
  expect(asked).toHaveBeenCalledOnce();
  const next = { ...other, device: 'next' };
  control.attach(next);
  vi.advanceTimersByTime(29999);
  expect(control.ask(next)).toBe(false);
  vi.advanceTimersByTime(1);
  expect(control.ask(next)).toBe(true);
  vi.advanceTimersByTime(10000);
  expect(control.answer(owner, other.person, false)).toBe(true);
  vi.advanceTimersByTime(29999);
  expect(control.ask(other)).toBe(false);
  vi.advanceTimersByTime(1);
  expect(control.ask(other)).toBe(true);
  control.close();
  expect(vi.getTimerCount()).toBe(0);
});
it('gives control at once when nobody has it, and asks when somebody does', () => {
  const { control, owner, other, asked } = fixture();
  control.release(owner);
  expect(control.ask(other)).toBe(true);
  expect(control.owns(other)).toBe(true);
  expect(asked).not.toHaveBeenCalled();
  const third = { person: 'third', device: 'c' };
  control.attach(third);
  control.ask(third);
  expect(control.owns(third)).toBe(false);
  expect(asked).toHaveBeenCalledOnce();
  control.close();
});
it('tells who asked, and who was asked, when a request ends without control', () => {
  const { control, owner, other, over } = fixture();
  control.ask(other);
  control.answer(owner, 'guest', false);
  expect(over.mock.calls).toEqual([[other, true]]);
  vi.advanceTimersByTime(30000);

  control.ask(other);
  control.release(other);
  expect(over).toHaveBeenLastCalledWith(other, false);
  vi.advanceTimersByTime(30000);

  control.ask(other);
  vi.advanceTimersByTime(30000);
  expect(over).toHaveBeenLastCalledWith(other, true);

  control.ask(other);
  control.answer(owner, 'guest', true);
  expect(over).toHaveBeenLastCalledWith(other, false);
  expect(over).toHaveBeenCalledTimes(4);
  control.close();
});

const DESK = { person: 'owner', device: 'here' };
const MINUTE = 60_000;
function atDesk(typedAgo: number | null) {
  vi.useFakeTimers();
  const [asked, changed, over] = [vi.fn(), vi.fn(), vi.fn()];
  const control = createControl({ owner: 'owner', here: DESK, asked, changed, over });
  if (typedAgo !== null) control.typedHere(typedAgo);
  const guest = { person: 'guest', device: 'b' };
  control.attach(guest);
  return { control, guest, asked };
}
it('someone who just typed at the machine itself is asked first', () => {
  const { control, guest, asked } = atDesk(4 * MINUTE);
  expect(control.current()).toBe('owner');
  control.ask(guest);
  expect(control.owns(guest)).toBe(false);
  expect(asked).toHaveBeenCalledOnce();
  expect(control.pending(DESK)).toHaveLength(1);
  expect(control.answer(DESK, 'guest', true)).toBe(true);
  expect(control.owns(guest)).toBe(true);
  expect(control.typedHere()).toBe(false);
  expect(control.ask(DESK)).toBe(true);
  expect(control.owns(guest)).toBe(false);
  control.close();
  expect(vi.getTimerCount()).toBe(0);
});
it('five minutes after the last key there, or once it is off the screen, nobody has control', () => {
  const { control, guest, asked } = atDesk(4 * MINUTE);
  vi.advanceTimersByTime(MINUTE - 1);
  expect(control.typedHere()).toBe(true);
  vi.advanceTimersByTime(5 * MINUTE - 1);
  expect(control.current()).toBe('owner');
  vi.advanceTimersByTime(1);
  expect(control.current()).toBeNull();
  control.typedHere();
  control.leaveHere();
  expect(control.current()).toBeNull();
  control.ask(guest);
  expect(control.owns(guest)).toBe(true);
  expect(asked).not.toHaveBeenCalled();
  control.close();
});
it('an idle desk leaves control to whoever took it', () => {
  const { control, guest } = atDesk(4 * MINUTE);
  control.ask(guest);
  control.answer(DESK, 'guest', true);
  vi.advanceTimersByTime(10 * MINUTE);
  expect(control.owns(guest)).toBe(true);
  control.leaveHere();
  expect(control.owns(guest)).toBe(true);
  control.close();
});
it('control taken at the desk without a key lapses as well', () => {
  const { control, guest } = atDesk(null);
  control.ask(guest);
  control.ask(DESK);
  vi.advanceTimersByTime(5 * MINUTE);
  expect(control.current()).toBeNull();
  control.close();
});
it('whoever waits gets control when it is given up', () => {
  const { control, owner, other } = fixture();
  control.ask(other);
  control.release(owner);
  expect(control.owns(other)).toBe(true);
  control.close();
});

it('neither the requester nor another watcher can answer', () => {
  const { control, owner, other } = fixture();
  const watcher = { person: 'watcher', device: 'c' };
  control.attach(watcher);
  control.ask(other);
  expect(control.answer(other, other.person, true)).toBe(false);
  expect(control.answer(watcher, other.person, false)).toBe(false);
  expect(control.owns(owner)).toBe(true);
  expect(control.answer(owner, other.person, true)).toBe(true);
  control.close();
});

it('going idle leaves a request unanswered for its original thirty seconds', () => {
  const { control, guest } = atDesk(290_000);
  control.ask(guest);
  vi.advanceTimersByTime(10_000);
  expect(control.current()).toBeNull();
  expect(control.pending(DESK)).toHaveLength(1);
  vi.advanceTimersByTime(19_999);
  expect(control.pending(DESK)).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(control.pending(DESK)).toHaveLength(0);
  expect(control.current()).toBeNull();
  expect(control.ask(guest)).toBe(true);
  expect(control.owns(guest)).toBe(true);
  control.close();
});
