import type { RuntimeEvent } from '@conduit/workspace/contracts/terminal-runtime';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createSetupShell } from './setup-shell';

function setup(started = true) {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const listeners = new Set<(event: RuntimeEvent) => void>();
  const say = (data: string, sessionId = 'shell') => {
    for (const cb of [...listeners]) cb({ type: 'data', sessionId, generation: 1, data });
  };
  const remove = vi.fn(async () => {});
  const early = vi.fn();
  const shell = createSetupShell({
    create: async () => 'shell',
    async start() {
      early();
      return started;
    },
    remove,
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const answer = vi.fn();
  return { shell, say, listeners, remove, early, answer };
}

it('waits until the shell has written its prompt and is quiet', async () => {
  const s = setup();
  void s.shell.prompted(await s.shell.open('/home')).then(s.answer);
  s.say('Welcome');
  await vi.advanceTimersByTimeAsync(300);
  s.say('$ ');
  s.say('noise', 'other');
  await vi.advanceTimersByTimeAsync(300);
  expect(s.answer).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(300);
  expect(s.answer).toHaveBeenCalledWith(true);
  expect(s.listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
it('hears a prompt that is there before the start has returned', async () => {
  const s = setup();
  s.early.mockImplementation(() => s.say('$ '));
  void s.shell.prompted(await s.shell.open('/home')).then(s.answer);
  await vi.advanceTimersByTimeAsync(500);
  expect(s.answer).toHaveBeenCalledWith(true);
});
it('gives up on a shell that prints nothing, never stops printing, or ends', async () => {
  const quiet = setup();
  void quiet.shell.prompted(await quiet.shell.open('/home')).then(quiet.answer);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(quiet.answer).toHaveBeenCalledWith(false);

  const loud = setup();
  void loud.shell.prompted(await loud.shell.open('/home')).then(loud.answer);
  for (let i = 0; i < 100; i++) {
    loud.say('.');
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(loud.answer).toHaveBeenCalledWith(false);

  const ended = setup();
  void ended.shell.prompted(await ended.shell.open('/home')).then(ended.answer);
  for (const cb of [...ended.listeners])
    cb({ type: 'exit', sessionId: 'shell', generation: 1, code: 1, reason: 'exited' });
  await vi.advanceTimersByTimeAsync(0);
  expect(ended.answer).toHaveBeenCalledWith(false);
  expect(ended.listeners.size).toBe(0);
  expect(await ended.shell.prompted('unknown')).toBe(false);
});
it('leaves nothing behind when the shell does not start', async () => {
  const s = setup(false);
  await expect(s.shell.open('/home')).rejects.toThrow();
  expect(s.remove).toHaveBeenCalledWith('shell');
  expect(s.listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
