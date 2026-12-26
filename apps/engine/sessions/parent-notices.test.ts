import { expect, it } from 'vitest';
import { parentNotices } from './parent-notices';

const LINUX = '11111111-1111-4111-8111-111111111111';
const here = (session: string) => ({ machine: null, session });
const far = { machine: LINUX, session: 'far' };
/** As a reader on `at` finds it in list_sessions. */
const name = (agent: { machine: string | null; session: string }, at: string | null) =>
  `<${agent.session} for ${at === null ? 'here' : 'linux'}>`;

it('tells the agent, its new parent and its old one, each once and by names they can use', () => {
  const told = parentNotices({ session: 'worker', from: here('old'), to: far }, name);
  expect(told.map(({ to }) => to)).toEqual([here('worker'), far, here('old')]);
  const [agent, next, old] = told.map(({ text }) => text);
  expect(agent).toContain('Your parent is now <far for here>');
  expect(agent).toContain('<old for here> no longer directs you');
  expect(next).toContain('<worker for linux> is now your subagent');
  expect(old).toContain('<worker for here> is no longer your subagent');
  expect(old).toContain('<far for here> directs it now');
});

it('tells only those there are', () => {
  const first = parentNotices({ session: 'worker', from: null, to: far }, name);
  expect(first.map(({ to }) => to)).toEqual([here('worker'), far]);
  expect(first[0].text).not.toContain('no longer directs');
  const last = parentNotices({ session: 'worker', from: far, to: null }, name);
  expect(last.map(({ to }) => to)).toEqual([here('worker'), far]);
  expect(last[0].text).toContain('You have no parent agent now');
  expect(last[1].text).toContain('It has no parent now');
});
