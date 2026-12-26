import type { LibraryChange } from '@conduit/protocol/network/library';
import { expect, it, vi } from 'vitest';
import { approve, reviewDigest } from './approval';

const shown: LibraryChange = {
  id: crypto.randomUUID(),
  author: { kind: 'person', id: crypto.randomUUID() },
  base: 7,
  reason: 'fix',
  at: 1,
  state: 'pending',
  digest: '',
  files: [{ kind: 'put', path: 'guide', previous: null, content: { text: 'reviewed' } }],
};
it('approve sends the digest of what is on screen', async () => {
  const digest = await reviewDigest(shown);
  const sign = vi.fn(async () => ({ id: 'passkey' }));
  const send = vi.fn(async () => {});
  const request = vi.fn(async () => ({ options: { challenge: 'challenge' }, digest }));
  await approve({ ...shown, digest }, { request, sign, send });
  expect(sign).toHaveBeenCalledWith({ challenge: 'challenge' }, digest);
  expect(send).toHaveBeenCalledWith(shown.id, { id: 'passkey' });
  for (const change of [
    { ...shown, base: 8, digest },
    { ...shown, digest: 'different' },
    { ...shown, digest, files: [] },
  ]) {
    await expect(approve(change, { request, sign, send })).rejects.toThrow();
  }
  request.mockResolvedValue({ options: { challenge: 'other' }, digest: 'replaced' });
  await expect(approve({ ...shown, digest }, { request, sign, send })).rejects.toThrow();
  expect(sign).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
});
it('gets new options for an edited erase selection and signs only the chosen paths', async () => {
  const { client } = await import('./data');
  const sign = vi.fn(async () => ({ challenge: 'new' }));
  const shown = {
    paths: ['a', 'b'],
    recommended: ['a', 'b'],
    sameContent: ['b'],
    options: { challenge: 'old' },
  };
  const library = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      value: { ...shown, paths: ['a'], options: { challenge: 'new' } },
    })
    .mockResolvedValueOnce({ ok: true, value: {} })
    .mockResolvedValueOnce({ ok: true, value: shown });
  const api = client({ call: vi.fn(), library }, 'network', sign);
  await api.erase('a', ['a'], shown);
  expect(library).toHaveBeenNthCalledWith(1, 'network', 'POST erase-options', {
    body: { path: 'a', paths: ['a'] },
  });
  expect(library).toHaveBeenNthCalledWith(2, 'network', 'POST erase', {
    body: { path: 'a', paths: ['a'], assertion: { challenge: 'new' } },
  });
  await expect(api.erase('a', ['a'], shown)).rejects.toThrow(/changed/);
  expect(sign).toHaveBeenCalledTimes(1);
});
it('hands a Desktop review to the browser with the reviewed digest and never signs locally', async () => {
  const { client } = await import('./data');
  const send = vi.fn(),
    sign = vi.fn(),
    open = vi.fn();
  const api = client({ call: vi.fn(), library: send }, 'network', sign, undefined, open);
  const digest = await reviewDigest(shown);
  await api.approveShown({ ...shown, digest });
  expect(open).toHaveBeenCalledWith({
    network: 'network',
    action: 'approve',
    id: shown.id,
    digest,
  });
  expect(send).not.toHaveBeenCalled();
  expect(sign).not.toHaveBeenCalled();
});
it('keeps erase choices out of server URLs and restores the exact review after reauthentication', async () => {
  const { reviewUrl, parseTarget } = await import('./browser-review');
  const target = {
    action: 'erase' as const,
    network: crypto.randomUUID(),
    path: 'docs/account #1',
    paths: ['docs/account #1', 'copy'],
  };
  const url = new URL(reviewUrl('https://example.org', target));
  expect(url.pathname + url.search).toBe('/');
  expect(parseTarget(url.hash)).toEqual(target);
  expect(parseTarget('#library=%ZZ')).toBeUndefined();
  expect(() => reviewUrl('javascript:alert(1)', target)).toThrow();
});
