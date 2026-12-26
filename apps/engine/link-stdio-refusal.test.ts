import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptySnapshot } from './compose';
import type { ShellCore } from './lifecycle/shell';
import { runServer } from './main';

/** So that a run which wrongly starts a server composes nothing real. */
const core: ShellCore = {
  start: () => new Promise(() => {}),
  beginStopping: async () => {},
  killSessions: async () => 0,
  persist: async () => {},
  snapshot: emptySnapshot,
  idleState: async () => ({ liveTerminals: 0, pendingTimers: false, busyTokens: false }),
};

describe('a machine that still dials over SSH', () => {
  let dir: string | undefined;
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    vi.restoreAllMocks();
    await close?.();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('is told the link is refused, and nothing is started or written', async () => {
    dir = mkdtempSync(join(tmpdir(), 'old-peer-'));
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const result = await runServer(['--link-stdio', '--user-data', dir], { core });
    close = result.close;
    // The line and the exit code are what the old dialer reads as a refusal.
    expect(result.code).toBe(3);
    expect(stderr.mock.calls.map((call) => String(call[0])).join('')).toBe(
      'conduit-bridge: refused\n',
    );
    expect(result.transport).toBeUndefined();
    expect(readdirSync(dir)).toEqual([]);
  });
});
