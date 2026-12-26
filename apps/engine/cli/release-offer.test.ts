import { afterEach, expect, it, vi } from 'vitest';
import { createReleaseOffer, readOffer } from './release-offer';

const platform = 'linux-x64';
const sha256 = 'ab'.repeat(32);
const file = { name: 'conduit-lite-1.10.0-linux-x64.tar.gz', sha256 };
const manifest = { version: '1.10.0', files: { [platform]: file } };
const text = JSON.stringify(manifest);
const opts = { platform, current: '1.9.0' };
afterEach(() => {
  vi.useRealTimers();
});
it('accepts only a newer release with the exact platform archive and digest', () => {
  expect(readOffer(text, opts)).toEqual({ version: manifest.version, sha256 });
  for (const current of ['1.10.0', '1.11.0', '2.0.0'])
    expect(readOffer(text, { ...opts, current })).toBeNull();
  expect(readOffer(text, { ...opts, platform: 'darwin-arm64' })).toBeNull();
});
it.each([
  text.replace('1.10.0', '01.10.0'),
  text.replace('1.10.0', '1.10.1'),
  text.replace(sha256, 'a'),
  text.replace('linux-x64.tar.gz', '../linux-x64.tar.gz'),
  text.replace('{', '{"version":"8.0.0",'),
  text.replace('{', '{"url":"https://example.org",'),
  text.replace('"name":', '"extra":0,"name":'),
  text.replace('linux-x64', 'custom'),
  text + ' '.repeat(65536),
])('rejects malformed or ambiguous release metadata %#', (input) => {
  expect(() => readOffer(input, opts)).toThrow();
});
it('checks the repository on start and every six hours, and stops on close', async () => {
  vi.useFakeTimers();
  const request = vi.fn(async () => new Response(text));
  const poll = createReleaseOffer({ ...opts, request });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledWith(
      'https://github.com/nima-karami/conduit/releases/latest/download/conduit-lite.json',
      expect.objectContaining({ redirect: 'manual' }),
    );
    expect(poll.get()).toEqual({ version: manifest.version, sha256 });
    await vi.advanceTimersByTimeAsync(21600000 - 1);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    poll.close();
  }
  await vi.advanceTimersByTimeAsync(21600000);
  expect(request).toHaveBeenCalledTimes(2);
});
it('cancels oversized streams and never follows an insecure redirect', async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(65537));
          },
          cancel,
        }),
      ),
    )
    .mockResolvedValueOnce(Response.redirect('http://github.com/asset'))
    .mockResolvedValueOnce(Response.redirect('https://other.example.org/asset'));
  const poll = createReleaseOffer({ ...opts, request });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(43200000);
    expect(request).toHaveBeenCalledTimes(3);
    expect(poll.get()).toBeNull();
  } finally {
    poll.close();
  }
});
it('follows GitHub asset redirects and clears withdrawn releases', async () => {
  vi.useFakeTimers();
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.redirect('https://release-assets.githubusercontent.com/archive'),
    )
    .mockResolvedValueOnce(new Response(text))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const poll = createReleaseOffer({ ...opts, request });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(poll.get()?.version).toBe('1.10.0');
    await vi.advanceTimersByTimeAsync(21600000);
    expect(poll.get()).toBeNull();
  } finally {
    poll.close();
  }
});
it('aborts the in-flight request on shutdown and ignores a late response', async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<Response>();
  let signal: AbortSignal | undefined | null;
  const poll = createReleaseOffer({
    ...opts,
    request: async (_, init) => {
      signal = init?.signal;
      return pending.promise;
    },
  });
  poll.close();
  expect(signal?.aborted).toBe(true);
  pending.resolve(new Response(text));
  await vi.advanceTimersByTimeAsync(0);
  expect(poll.get()).toBeNull();
});
