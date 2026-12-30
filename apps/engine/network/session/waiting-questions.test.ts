import { expect, it } from 'vitest';
import { askedSessions, rowAsks, waitingQuestions } from './waiting-questions';

const ask = (callerSessionId: string) => ({ callerSessionId });
const request = (
  session: string | null,
  over: { source?: 'message' | 'observed'; kind?: 'attend'; remote?: object } = {},
) => ({
  session,
  source: 'agent' as const,
  kind: 'confirm' as const,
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

it('says 0 only of an agent that needs its owner with nothing asked of them', () => {
  const row = (
    needsYou: boolean,
    asks: ReturnType<typeof ask>[],
    requests: ReturnType<typeof request>[],
  ) => rowAsks('one', needsYou, waitingQuestions(asks, requests), askedSessions(asks, requests));
  const attend = request('one', { source: 'observed', kind: 'attend' });
  expect(row(true, [], [])).toBe(0);
  expect(row(true, [], [attend])).toBe(0);
  expect(row(true, [], [request('one')])).toBeUndefined();
  expect(row(true, [], [attend, request('one')])).toBeUndefined();
  expect(row(true, [], [request('one', { source: 'message' })])).toBeUndefined();
  expect(row(true, [ask('one')], [])).toBe(1);
  expect(row(false, [], [])).toBeUndefined();
});
