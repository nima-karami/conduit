import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type Harness,
  runtimeHarness as harness,
  labelsFor,
  launch,
} from '../../../apps/engine/runtime/testing/harness';

// Models without history, which a resize can still break: the real ones no longer do.
vi.mock('../../../apps/engine/runtime/session-screens', async (original) => {
  const real = await original<typeof import('../../../apps/engine/runtime/session-screens')>();
  return {
    ...real,
    createSessionScreens: (opts: Parameters<typeof real.createSessionScreens>[0]) =>
      real.createSessionScreens({ ...opts, scrollback: 0 }),
  };
});

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const calls = (method: string) => h.fake.calls.filter((c) => c.method === method);

async function live(overrides?: Parameters<typeof harness>[0]) {
  h = await harness(overrides);
  await h.runtime.start();
  h.fake.paint = Buffer.from('\x1b[2J\x1b[H');
  const ids = launch(1);
  await h.tokens.reserve('s1', ids);
  h.runtime.resize('s1', { cols: 40, rows: 5 });
  await h.runtime.spawn('s1', { command: 'node', args: [], cwd: '/' }, labelsFor('s1', ids), ids);
  h.runtime.screens.ensure('s1', { seedTail: false });
  await expect.poll(() => h.events.some((e) => e.type === 'paint')).toBe(true);
  return h.attachChannels.at(-1) ?? -1;
}

const dataCount = () => h.events.filter((e) => e.type === 'data').length;

describe('a screen model that a resize broke', () => {
  it('reads unknown, and an observer paint makes a new one', async () => {
    const uncaught: unknown[] = [];
    const catchIt = (error: unknown) => uncaught.push(error);
    process.on('uncaughtException', catchIt);
    try {
      const channel = await live();
      h.runtime.resize('s1', { cols: 80, rows: 24 });
      const send = async (lengths: number[]) => {
        const before = dataCount();
        h.fake.send(channel, Buffer.from(lengths.map((n) => `${'x'.repeat(n)}\r\n`).join('')));
        await expect.poll(dataCount).toBeGreaterThan(before);
        return h.runtime.screen('s1');
      };
      await send([200, 300, 200, 300, 300, 100]);
      const attaches = calls('terminal.attach').length;
      h.fake.paint = Buffer.from('\x1b[2J\x1b[Hrebuilt');
      h.runtime.resize('s1', { cols: 52, rows: 28 });
      h.runtime.resize('s1', { cols: 47, rows: 35 });
      await expect(h.runtime.screen('s1')).resolves.toBeNull();
      await expect
        .poll(async () => (await h.runtime.screen('s1'))?.lines[0], { timeout: 5000 })
        .toBe('rebuilt');
      expect(calls('terminal.attach').length).toBe(attaches + 1);
      const after = await send([200]);
      expect(after?.lines).toHaveLength(35);
      expect(after?.lines[0]).toMatch(/^rebuiltx+$/);
      expect(h.logs.filter((m) => m.includes('screen model'))).toHaveLength(1);
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', catchIt);
    }
  });
});
