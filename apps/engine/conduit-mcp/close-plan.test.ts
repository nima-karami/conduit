import { expect, it, vi } from 'vitest';
import { createClosePlans } from './close-plan';
import { createLedClose } from './led-close';

const FAR = '22222222-2222-4222-8222-222222222222';
const far = { machine: FAR, session: 'far' };

it.each([
  [20, 'did not answer in time. It may have closed', 1],
  [0, 'no time left to ask Mac. Nothing was closed', 0],
])('gives another machine only the %i ms that the call has left', async (left, words, asked) => {
  const signals: AbortSignal[] = [];
  const ask = vi.fn((_machine: unknown, _args: unknown, _from: unknown, signal: AbortSignal) => {
    signals.push(signal);
    return new Promise<never>(() => {});
  });
  const led = createLedClose({
    here: () => '11111111-1111-4111-8111-111111111111',
    exists: () => true,
    leadOf: () => null,
    leadElsewhere: () => ({ machine: null, session: 'lead' }),
    owns: () => true,
    machineName: () => 'Mac',
    ask,
  });
  const plan = createClosePlans({
    led,
    exists: () => true,
    seen: () => [{ ...far, name: 'far@Mac', parent: { machine: null, session: 'lead' } }],
    find: () => far,
    machineName: () => 'Mac',
    now: () => 1000,
    askPlain: vi.fn(),
  })('lead', { sessions: ['far@Mac'] });
  const help = plan?.help(true, {
    plain: () => false,
    prove: () => true,
    refusal: () => null,
    until: 1000 + left,
  });
  const answer = await help?.named('far@Mac')?.away?.close(new AbortController().signal);
  expect(answer).toMatchObject({
    ok: false,
    error: { code: 'timed_out', message: expect.stringContaining(words) },
  });
  expect(ask).toHaveBeenCalledTimes(asked);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
});
