import { expect, it, vi } from 'vitest';
import { toolError } from '../../../packages/workspace/conduit-mcp/types';
import type { SessionParent } from '../../../packages/workspace/sessions/session-parent';
import { createLedClose, mayTryWithoutLeading } from './led-close';

const HERE = '11111111-1111-4111-8111-111111111111';
const FAR = '22222222-2222-4222-8222-222222222222';
const THIRD = '33333333-3333-4333-8333-333333333333';
const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [A, B, C, D] = [1, 2, 3, 4].map(ID);
const signal = new AbortController().signal;
const here = (session: string): SessionParent => ({ machine: null, session });
const at = (machine: string, session: string) => ({ machine, session });

function setup() {
  const records = new Map<string, SessionParent | null>();
  const elsewhere = new Map<string, SessionParent>();
  const own = new Set([HERE, FAR, THIRD]);
  const ask = vi.fn<Parameters<typeof createLedClose>[0]['ask']>(async () => ({
    ok: true,
    value: { closed: C },
  }));
  const led = createLedClose({
    here: () => HERE,
    exists: (id) => records.has(id),
    leadOf: (id) => records.get(id) ?? null,
    leadElsewhere: ({ session }) => elsewhere.get(session) ?? null,
    owns: (machine) => own.has(machine),
    machineName: (machine) => (machine === FAR ? 'Mac' : 'Tower'),
    ask,
  });
  return { records, elsewhere, own, ask, led };
}

it('finds the way down, here and across machines', () => {
  const { records, elsewhere, led } = setup();
  records.set(A, null).set(B, here(A)).set(D, at(FAR, C));
  elsewhere.set(C, at(HERE, B));
  expect(led.wayTo(A, here(B))).toEqual([here(B)]);
  expect(led.wayTo(A, here(D))).toEqual([here(B), at(FAR, C), here(D)]);
  expect(led.wayTo(B, here(A))).toBeNull();
  expect(led.wayTo(A, here(A))).toBeNull();
});

it('ends at a loop, a way that is too long, and a machine of someone else', () => {
  const { records, elsewhere, own, led } = setup();
  records.set(B, at(FAR, C));
  elsewhere.set(C, at(HERE, B));
  expect(led.wayTo(A, here(B))).toBeNull();
  const chain = Array.from({ length: 9 }, (_, i) => `s${i}`);
  for (const [i, id] of chain.entries()) records.set(id, here(i ? chain[i - 1] : A));
  expect(led.wayTo(A, here('s7'))).toHaveLength(8);
  expect(led.wayTo(A, here('s8'))).toBeNull();
  elsewhere.set(C, at(HERE, A));
  expect(led.wayTo(A, at(FAR, C))).toHaveLength(1);
  own.delete(FAR);
  expect(led.wayTo(A, at(FAR, C))).toBeNull();
});

it('knows what is below an agent of another machine from its own record alone', () => {
  const { records, elsewhere, led } = setup();
  const lead = { machine: FAR, session: A, own: true };
  records.set(B, at(FAR, A)).set(D, here(B));
  expect(led.isBelow(lead, B)).toBe(true);
  expect(led.isBelow(lead, D)).toBe(true);
  expect(led.isBelow({ ...lead, session: C }, D)).toBe(false);
  expect(led.isBelow({ ...lead, machine: THIRD }, D)).toBe(false);
  expect(led.isBelow({ ...lead, own: false }, D)).toBe(false);
  // What another machine says of its sessions proves nothing.
  records.set(B, at(THIRD, C));
  elsewhere.set(C, at(FAR, A));
  expect(led.isBelow(lead, D)).toBe(false);
  records.set(B, here(D));
  expect(led.isBelow(lead, D)).toBe(false);
});

it('asks the next machine as the session in between', async () => {
  const { records, led, ask } = setup();
  records.set(B, here(A));
  const way = [here(B), at(FAR, C), at(THIRD, D)];
  expect(await led.close(A, way, signal)).toMatchObject({ ok: true });
  expect(ask).toHaveBeenCalledExactlyOnceWith(
    FAR,
    { session: C, led: true, path: [at(THIRD, D)], via: [at(HERE, A)] },
    B,
    signal,
  );
});

it('sends nothing when its own part of the way does not hold', async () => {
  const { records, led, ask } = setup();
  records.set(B, null);
  const refused = await led.close(A, [here(B), at(FAR, C)], signal);
  expect(mayTryWithoutLeading(refused)).toBe(true);
  expect(ask).not.toHaveBeenCalled();
});

it.each([
  ['its lead', FAR, A, true, true],
  ['another session there', FAR, D, true, false],
  ['the same session of another machine', THIRD, A, true, false],
  ['its lead, working for someone else', FAR, A, false, false],
])('closes only for %s', (_who, machine, session, own, may) => {
  const { records, led } = setup();
  records.set(B, at(FAR, A));
  const args = { session: B, led: true, path: [], via: [] };
  expect(led.received({ machine, session, own }, args).ok).toBe(may);
});

it('stops when the session changes hands, not when it is gone', () => {
  const { records, led } = setup();
  records.set(B, at(FAR, A));
  const asked = led.received(
    { machine: FAR, session: A, own: true },
    { session: B, led: true, path: [], via: [] },
  );
  if (!asked.ok) throw Error('refused');
  expect(asked.still()).toBe(true);
  records.set(B, at(FAR, D));
  expect(asked.still()).toBe(false);
  records.delete(B);
  expect(asked.still()).toBe(true);
});

it('passes a request on only below a session that the sender leads', async () => {
  const { records, led, ask } = setup();
  const from = { machine: FAR, session: A, own: true };
  const args = { session: B, led: true, path: [at(THIRD, C)], via: [] };
  records.set(B, here(D)).set(D, null);
  expect(led.received(from, args).ok).toBe(false);
  records.set(B, at(FAR, A));
  const asked = led.received(from, args);
  if (!asked.ok) throw Error('refused');
  records.set(B, at(FAR, D));
  expect(await asked.forward(signal)).toMatchObject({ ok: false, error: { reason: 'not_led' } });
  expect(ask).not.toHaveBeenCalled();
  records.set(B, at(FAR, A));
  await asked.forward(signal);
  expect(ask).toHaveBeenCalledExactlyOnceWith(
    THIRD,
    { session: C, led: true, path: [], via: [at(FAR, A)] },
    B,
    signal,
  );
});

it.each([
  [{ session: B }],
  [{ session: B, led: false, path: [], via: [] }],
  [{ session: B, led: true, path: [] }],
  [{ session: B, led: true, path: [], via: [], extra: 1 }],
  [{ session: B, led: true, path: Array(8).fill(at(HERE, C)), via: [] }],
])('refuses a request it does not know: %o', (args) => {
  const { records, led } = setup();
  records.set(B, at(FAR, A));
  expect(led.received({ machine: FAR, session: A, own: true }, args)).toMatchObject({
    ok: false,
    error: { code: 'invalid_args' },
  });
});

it.each([
  ['invalid_args', undefined, [], 'Update Conduit on Mac, or close it alone with session.', true],
  ['unreachable', 'machine_offline', [], 'Mac is offline. Nothing was closed.', false],
  [
    'unreachable',
    'machine_offline',
    [at(THIRD, D)],
    'Mac is offline, so it can’t confirm that you lead this session. Nothing was closed.',
    false,
  ],
  [
    'timed_out',
    'timeout',
    [],
    'Mac did not answer in time. It may have closed. Check list_sessions.',
    false,
  ],
] as const)('says what %s (%s) means', async (code, reason, rest, message, again) => {
  const { led, ask } = setup();
  ask.mockResolvedValue({ ok: false, error: toolError(code, 'x', undefined, { reason }) });
  const answer = await led.close(A, [at(FAR, C), ...rest], signal);
  expect(answer).toMatchObject({ ok: false, error: { message } });
  expect(mayTryWithoutLeading(answer)).toBe(again);
});

it('refuses a request that crossed a machine of someone else', () => {
  const { records, own, led } = setup();
  records.set(B, at(FAR, A));
  const args = { session: B, led: true, path: [], via: [at(THIRD, D)] };
  const from = { machine: FAR, session: A, own: true };
  const asked = led.received(from, args);
  if (!asked.ok) throw Error('refused');
  expect(asked.first).toEqual(at(THIRD, D));
  expect(asked.still()).toBe(true);
  own.delete(THIRD);
  expect(asked.still()).toBe(false);
  expect(led.received(from, args).ok).toBe(false);
});
