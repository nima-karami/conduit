import { expect, it } from 'vitest';
import { waitingQuestions } from './waiting-questions';

const ask = (callerSessionId: string) => ({ callerSessionId });
const request = (session: string | null, over: { source?: 'message'; remote?: object } = {}) => ({
  session,
  source: 'agent' as const,
  ...over,
});

it('counts each permission asked', () => {
  const counts = waitingQuestions([ask('one'), ask('one'), ask('two')], [request('one')]);
  expect([...counts]).toEqual([
    ['one', 2],
    ['two', 1],
  ]);
});

it('knows an agent waits for an answer the bell lists as the agent, not as a question', () => {
  expect([...waitingQuestions([], [request('one')])]).toEqual([['one', 0]]);
});

it('leaves out messages, requests of other machines’ agents and ones without a session', () => {
  const requests = [
    request('one', { source: 'message' }),
    request('one', { remote: {} }),
    request(null),
  ];
  expect(waitingQuestions([], requests).size).toBe(0);
});
