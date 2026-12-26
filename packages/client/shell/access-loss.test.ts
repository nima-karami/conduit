import { qualify } from '@conduit/workspace/contracts/machine-id';
import { beforeEach, expect, it, vi } from 'vitest';
import { createAccessLoss } from './access-loss';

const MAC = '00000000-0000-4000-8000-000000000010';
const OTHER = '00000000-0000-4000-8000-000000000011';
const one = qualify(MAC, 's1');
const two = qualify(MAC, 's2');
const say = vi.fn();
const loss = () =>
  createAccessLoss({
    sessions: () => [
      { id: 'local', name: 'local' },
      { id: one, name: 'fix login' },
      { id: two, name: 'docs' },
    ],
    shown: () => [one],
    machineName: (id) => (id === MAC ? 'Mac' : undefined),
    say,
  });
beforeEach(() => say.mockClear());

it('names the machine once, however many of its agents were open', () => {
  const notices = loss();
  notices.machine(MAC, 'You no longer have access');
  notices.session(one, 'This session is no longer available');
  notices.session(two, 'This session is no longer available');
  expect(say.mock.calls).toEqual([['Mac: You no longer have access']]);
});

it('says it again when access is given back and lost again', async () => {
  const notices = loss();
  notices.machine(MAC, 'You no longer have access');
  await Promise.resolve();
  notices.session(one, 'This session is no longer available');
  expect(say).toHaveBeenCalledTimes(2);
});

it('says nothing about a machine with nothing open here', () => {
  loss().machine(OTHER, 'You no longer have access');
  expect(say).not.toHaveBeenCalled();
});

it('names the agent that was on screen, and no other', () => {
  const notices = loss();
  notices.session(two, 'This session is no longer available');
  notices.session(one, 'This session is no longer available');
  expect(say.mock.calls).toEqual([['fix login: This session is no longer available']]);
});

it('says nothing when the person closed it', () => {
  const notices = loss();
  notices.closing(one);
  notices.session(one, 'This session is no longer available');
  expect(say).not.toHaveBeenCalled();
});

it('knows whether the person closed an agent that left', () => {
  const notices = loss();
  notices.closing(one);
  notices.session(one, 'This session is no longer available');
  expect([notices.isClosing(one), notices.isClosing(two)]).toEqual([true, false]);
  expect([notices.settled(one), notices.settled(two)]).toEqual([true, false]);
  notices.session(one, 'This session is no longer available');
  expect(say).toHaveBeenCalledTimes(1);
});
