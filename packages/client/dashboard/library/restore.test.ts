import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { expect, it, vi } from 'vitest';
import { client } from './data';

/** Answers `POST restore` with what each turn says; `kept` is what the Cloud has under an id. */
function cloud(...turns: (NetworkErrorCode | 'made')[]) {
  const sent: { id?: string; version: number }[] = [];
  const kept = new Map<string, object>();
  const library = vi.fn(async (_: string, route: string, input?: object) => {
    if (route === 'GET changes/:id') {
      const { id } = (input as { params: { id: string } }).params;
      const value = kept.get(id);
      return value ? { ok: true, value } : { ok: false, error: 'not_found' };
    }
    const { body } = input as { body: { id?: string; version: number } };
    sent.push(body);
    const turn = turns.shift() ?? 'made';
    return turn === 'made' ? { ok: true, value: { id: body.id } } : { ok: false, error: turn };
  });
  const api = client({ library, call: vi.fn() } as never, 'network');
  return { api, sent, kept, library };
}

it('repeats a restore whose answer was lost with the same id', async () => {
  const { api, sent } = cloud('timeout', 'made');
  await expect(api.restore(4, [])).rejects.toThrow('No answer. Try again.');
  await api.restore(4, []);
  expect(sent[0].id).toMatch(/^[0-9a-f-]{36}$/);
  expect(sent[1].id).toBe(sent[0].id);
});

it('opens the restore that was made although its answer was lost', async () => {
  const { api, library, sent } = cloud('timeout');
  const answer = library.getMockImplementation();
  library.mockImplementation(async (network, route, input) =>
    route === 'GET changes/:id'
      ? { ok: true, value: { id: sent[0].id, reason: 'made' } }
      : (answer?.(network, route, input) as never),
  );
  expect(await api.restore(4, [])).toMatchObject({ id: sent[0].id, reason: 'made' });
});

it('takes a new id once the last one was answered', async () => {
  const { api, sent } = cloud('made', 'invalid', 'made');
  await api.restore(4, []);
  await expect(api.restore(4, [])).rejects.toThrow();
  await api.restore(4, []);
  expect(new Set(sent.map(({ id }) => id)).size).toBe(3);
});

it('doesn’t give one version the id of another', async () => {
  const { api, sent } = cloud('timeout', 'made');
  await expect(api.restore(4, [])).rejects.toThrow();
  await api.restore(3, []);
  expect(sent[1].id).not.toBe(sent[0].id);
});
