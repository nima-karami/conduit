// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { cannotConnect, connectWhenAvailable, watchChunks } from './recovery';

it('signals a missing same-origin chunk once, including a failure caught by a lazy loader', () => {
  let record: (name: string, status: number) => void = () => {};
  vi.stubGlobal(
    'PerformanceObserver',
    class {
      constructor(callback: PerformanceObserverCallback) {
        record = (name, responseStatus) =>
          callback(
            {
              getEntries: () => [{ name, responseStatus }],
            } as unknown as PerformanceObserverEntryList,
            this as unknown as PerformanceObserver,
          );
      }
      observe() {}
      disconnect() {}
    },
  );
  const reload = vi.fn();
  window.addEventListener('conduit:chunk-missing', reload);
  const stop = watchChunks();
  try {
    const url = `${location.origin}/chunks/language-ABC.js`;
    record(url, 200);
    record('https://other.example/chunks/file.js', 404);
    record(`${location.origin}/api`, 404);
    expect(reload).not.toHaveBeenCalled();
    record(url, 404);
    record(url, 404);
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    stop();
    window.removeEventListener('conduit:chunk-missing', reload);
    vi.unstubAllGlobals();
  }
});
it('retries initial Cloud outages and stops on success or permanent failure', async () => {
  vi.useFakeTimers();
  try {
    const connect = vi
      .fn()
      .mockRejectedValueOnce({ code: 'cloud_unreachable' })
      .mockRejectedValueOnce({ code: 'signed_out' })
      .mockResolvedValue('ready');
    const status = vi.fn();
    const result = connectWhenAvailable(connect, status);
    await vi.advanceTimersByTimeAsync(999);
    expect(connect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2001);
    expect(await result).toBe('ready');
    expect(status).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60000);
    expect(connect).toHaveBeenCalledTimes(3);
    await expect(
      connectWhenAvailable(async () => {
        throw { code: 'invalid' };
      }, status),
    ).rejects.toMatchObject({ code: 'invalid' });
  } finally {
    vi.useRealTimers();
  }
});

it('offers a way on when it could not connect', () => {
  const page = document.createElement('div');
  page.textContent = 'Trying again…';
  const reload = vi.fn();
  cannotConnect(page, reload);
  page.querySelector('button')?.click();
  expect(page.textContent).toBe('Conduit could not connect. Reload');
  expect(reload).toHaveBeenCalledOnce();
});
