import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import { cloudTrace, currentTrace, withTrace } from '../../../packages/node-support/trace';
import { createCloudCaller } from '../../../packages/protocol/network/cloud-caller';
import { createTestCloud } from '../../../packages/test-support/network/test-cloud';

const TOKEN = 'private-token-5f2a';

it('sends Conduit Cloud the trace id, and writes a failed call once without its address', async () => {
  const cloud = await createTestCloud();
  onTestFinished(() => cloud.close());
  const records: Record<string, unknown>[] = [];
  const hooks = cloudTrace((level, data) =>
    records.push({ level, ...data, traceId: currentTrace() }),
  );
  const real = globalThis.fetch;
  const sent: (string | undefined)[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    sent.push((init?.headers as Record<string, string> | undefined)?.traceparent);
    return real(input, init);
  });
  onTestFinished(() => void vi.restoreAllMocks());
  const options = { origin: cloud.origin, token: async () => TOKEN };
  const traced = createCloudCaller({ ...options, ...hooks });
  const trace = 'e'.repeat(32);

  // The Cloud takes a request with the header and one without it.
  expect((await withTrace(trace, () => traced.call('GET keys'))).ok).toBe(true);
  expect((await createCloudCaller(options).call('GET keys')).ok).toBe(true);
  expect(sent[0]).toMatch(new RegExp(`^00-${trace}-[0-9a-f]{16}-01$`));
  expect(sent[1]).toBeUndefined();
  expect(records).toEqual([]);

  const id = randomUUID();
  const fail = () => traced.call('GET peers/:id', { params: { id } });
  const answer = await fail();
  await fail();
  if (answer.ok) throw Error('expected a refusal');
  expect(records).toEqual([
    {
      level: 'warn',
      route: 'GET peers/:id',
      result: answer.error,
      durationMs: expect.any(Number),
      traceId: sent[2]?.split('-')[1],
    },
    expect.objectContaining({ level: 'debug', traceId: sent[3]?.split('-')[1] }),
  ]);
  // Each call with no trace of its own starts one.
  expect(sent[2]?.split('-')[1]).not.toBe(sent[3]?.split('-')[1]);
  const written = JSON.stringify(records);
  for (const part of [TOKEN, id, cloud.origin]) expect(written).not.toContain(part);
  expect(currentTrace()).toBeUndefined();
});
