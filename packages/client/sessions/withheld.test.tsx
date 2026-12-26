// @vitest-environment jsdom
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ConfirmState } from '../components/confirm-dialog';
import { useWithheld } from './withheld';

const h = vi.hoisted(() => ({ sent: [] as Record<string, unknown>[], staleAnswer: false }));
vi.mock('../host-request', () => ({
  requestHost: async (make: (id: number) => Record<string, unknown>) => {
    h.sent.push(make(h.sent.length + 1));
    return h.staleAnswer
      ? {
          type: 'session:opResult',
          requestId: h.sent.length,
          ok: false,
          reason: 'needs_confirmation',
        }
      : { type: 'session:opResult', requestId: h.sent.length, ok: true };
  },
}));
type Sessions = Parameters<typeof useWithheld>[0]['sessions'];

const SAM = { linkId: 'sam', name: 'Sam' };
const JO = { linkId: 'jo', name: 'Jo' };
const RULE = { key: 'r1', tool: 'open_session', effect: 'allow_starts' } as const;
const waitsIn = { space: 'cloud-shop', name: 'shop', reached: true };
const away = { waitsIn: { ...waitsIn, reached: false } };
const one = (id: string, over: object = {}) => ({
  id,
  name: id,
  projectId: 'p1',
  waitsIn,
  ...over,
});

let root: Root;
let ask: (session: string) => void;
const showConfirm = vi.fn<(state: ConfirmState) => void>();
function Probe({ sessions }: { sessions: Sessions }) {
  ask = useWithheld({ sessions, showConfirm });
  return null;
}
const show = (sessions: Sessions) => act(async () => root.render(<Probe sessions={sessions} />));
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  h.sent.length = 0;
  h.staleAnswer = false;
  showConfirm.mockClear();
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
});

it('asks once for all agents of a space, and agrees to exactly what it showed', async () => {
  await show([one('a', { withheld: [SAM] }), one('b', { withheld: [SAM, JO] }), one('c')]);
  await pass(2000);
  expect(showConfirm).toHaveBeenCalledTimes(1);
  const [state] = showConfirm.mock.calls[0];
  expect(state).toMatchObject({
    title: 'Share 2 agents in “shop”?',
    confirmLabel: 'Share',
    focusCancel: true,
    viewers: { space: 'shop', people: [{ id: 'sam' }, { id: 'jo' }] },
  });
  await act(async () => state.onConfirm());
  await pass(0);
  expect(h.sent).toMatchObject([
    { sessionId: 'a', projectId: 'p1', confirmedGains: ['sam'], confirmedRules: [] },
    { sessionId: 'b', projectId: 'p1', confirmedGains: ['sam', 'jo'], confirmedRules: [] },
  ]);
});

it('is not asked again by itself, however often the list is sent, but is from the sign', async () => {
  const waiting = (over = {}) => [one('a', { withheld: [{ ...SAM }], ...over })];
  await show(waiting());
  // An agent that prints sends the list all the time. That must not put the question off.
  for (let i = 0; i < 4; i++) {
    await pass(400);
    await show(waiting());
  }
  expect(showConfirm).toHaveBeenCalledTimes(1);
  await pass(5000);
  expect(showConfirm).toHaveBeenCalledTimes(1);
  // Nor when the connection was gone for a moment.
  await show(waiting(away));
  await show(waiting());
  await pass(5000);
  expect(showConfirm).toHaveBeenCalledTimes(1);
  ask('a');
  expect(showConfirm).toHaveBeenCalledTimes(2);
  // Somebody else came: that is news.
  await show([one('a', { withheld: [SAM, JO] })]);
  await pass(2000);
  expect(showConfirm).toHaveBeenCalledTimes(3);
});

it('waits while its machine can’t reach the Cloud, and while another dialog is open', async () => {
  const waiting = [one('a', { withheld: [SAM] })];
  await show([one('a', { withheld: [SAM], ...away })]);
  await pass(5000);
  expect(showConfirm).not.toHaveBeenCalled();
  const other = document.body.appendChild(document.createElement('div'));
  other.setAttribute('aria-modal', 'true');
  await show(waiting);
  await pass(5000);
  expect(showConfirm).not.toHaveBeenCalled();
  other.remove();
  await pass(2000);
  expect(showConfirm).toHaveBeenCalledTimes(1);
});

it('asks for the agents of every machine in the space at once, each by what its machine knows', async () => {
  const far = qualify('3f8b2c1e-6a4d-4f0b-9c55-2f1d7e8a9b10', 'b');
  await show([one('a', { withheld: [SAM] }), one(far, { projectId: 'theirs', withheld: [SAM] })]);
  await pass(2000);
  expect(showConfirm).toHaveBeenCalledTimes(1);
  await act(async () => showConfirm.mock.calls[0][0].onConfirm());
  await pass(0);
  expect(h.sent[0]).toMatchObject({ sessionId: 'a', projectId: 'p1' });
  expect(h.sent[1]).toMatchObject({ sessionId: far, projectId: null, space: 'cloud-shop' });
});

it('asks about rules alone without speaking of people', async () => {
  await show([one('a', { withheldRules: [RULE] })]);
  await pass(2000);
  const [state] = showConfirm.mock.calls[0];
  expect(state).toMatchObject({
    title: 'Change what may be done to a?',
    confirmLabel: 'Apply',
    message: 'A rule allowing open session will apply to a.',
  });
  expect(state.viewers).toBeUndefined();
  await act(async () => state.onConfirm());
  await pass(0);
  expect(h.sent).toMatchObject([{ confirmedGains: [], confirmedRules: ['r1'] }]);
});

it('asks about the remaining items when a reply requires fresh confirmation', async () => {
  await show([one('a', { withheld: [SAM, JO] })]);
  await pass(2000);
  expect(showConfirm).toHaveBeenCalledTimes(1);
  h.staleAnswer = true;
  await show([one('a', { withheld: [SAM] })]);
  await act(async () => showConfirm.mock.calls[0][0].onConfirm());
  await pass(2000);
  expect(showConfirm).toHaveBeenCalledTimes(2);
  expect(showConfirm.mock.calls[1][0].viewers?.people.map(({ id }) => id)).toEqual(['sam']);
});
