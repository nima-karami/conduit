import { expect, it, vi } from 'vitest';
import { createDesktopStartup } from './desktop-startup';

it('only the reporting Desktop can confirm a change, and a disconnect forgets the setting', async () => {
  const emit = vi.fn();
  const startup = createDesktopStartup(emit);
  expect(await startup.get()).toBeNull();
  await expect(startup.set(true)).rejects.toThrow();
  startup.report(1, false);
  const changing = startup.set(true);
  expect(emit).toHaveBeenCalledWith(true);
  await expect(startup.set(false)).rejects.toThrow();
  startup.report(1, true);
  await changing;
  expect(await startup.get()).toBe(true);
  startup.disconnected(2);
  expect(await startup.get()).toBe(true);
  const pending = expect(startup.set(false)).rejects.toThrow();
  startup.disconnected(1);
  await pending;
  expect(await startup.get()).toBeNull();
  startup.report(2, null);
  await expect(startup.set(true)).rejects.toThrow();
});
it('stops waiting at five seconds and clears timers on shutdown', async ({ onTestFinished }) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const startup = createDesktopStartup(vi.fn());
  startup.report(1, false);
  const changing = expect(startup.set(true)).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(5000);
  await changing;
  const pending = expect(startup.set(true)).rejects.toThrow();
  startup.close();
  await pending;
  expect(vi.getTimerCount()).toBe(0);
});
