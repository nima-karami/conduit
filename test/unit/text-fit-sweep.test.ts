import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  applyRecropClips,
  captureSweepCrop,
  withSweepPass,
} from '../e2e/visual/text-fit-sweep-helpers.mjs';

describe('text-fit pass cleanup', () => {
  it('releases the profile when writing findings fails', async () => {
    const session = { app: {}, page: {} };
    const release = vi.fn();
    await expect(
      withSweepPass(
        { launch: async () => session, release, signal: new AbortController().signal },
        async () => {
          throw new Error('findings output failed');
        },
      ),
    ).rejects.toThrow('findings output failed');
    expect(release).toHaveBeenCalledExactlyOnceWith(session);
  });

  const cleanupFailure = new Error('profile removal failed');
  const failingRelease = (log: (message: string) => void) => ({
    launch: async () => ({}),
    release: async () => {
      throw cleanupFailure;
    },
    signal: new AbortController().signal,
    log,
  });

  it('logs and rejects a cleanup failure after a successful pass', async () => {
    const log = vi.fn();
    await expect(withSweepPass(failingRelease(log), () => 'done')).rejects.toBe(cleanupFailure);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('profile removal failed'));
  });

  it('keeps the scene error and attaches the cleanup failure', async () => {
    const log = vi.fn();
    const sceneFailure = new Error('scene failed');
    await expect(
      withSweepPass(failingRelease(log), () => {
        throw sceneFailure;
      }),
    ).rejects.toMatchObject({
      name: 'AggregateError',
      message: 'scene failed',
      errors: [sceneFailure, cleanupFailure],
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('profile removal failed'));
  });

  it('closes a running pass on interruption so a blocked capture can settle', async () => {
    const controller = new AbortController();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let unblock!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const session = { app: {}, page: {} };
    const release = vi.fn(unblock);

    const run = withSweepPass(
      { launch: async () => session, release, signal: controller.signal },
      async () => {
        markStarted();
        await blocked;
      },
    );
    await started;
    controller.abort();
    try {
      await vi.waitFor(() => expect(release).toHaveBeenCalledExactlyOnceWith(session), {
        timeout: 200,
        interval: 10,
      });
    } finally {
      unblock();
      await run;
    }
    expect(release).toHaveBeenCalledOnce();
  });

  it('releases the app if the signal arrives while the window is opening', async () => {
    const controller = new AbortController();
    const session = { app: {}, page: {} };
    let open!: (value: typeof session) => void;
    const launch = new Promise<typeof session>((resolve) => {
      open = resolve;
    });
    const release = vi.fn();
    const capture = vi.fn();
    const run = withSweepPass(
      { launch: () => launch, release, signal: controller.signal },
      capture,
    );
    controller.abort();
    open(session);
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(capture).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledExactlyOnceWith(session);
  });
});

describe('text-fit crop isolation', () => {
  it('logs a crop timeout and keeps the next finding capturable', async () => {
    const screenshot = vi
      .fn()
      .mockRejectedValueOnce(new Error('screenshot timed out'))
      .mockResolvedValueOnce(undefined);
    const page = { screenshot };
    const log = vi.fn();
    const clip = { x: 1, y: 2, width: 100, height: 20 };
    const options = { clip };
    const dir = mkdtempSync(join(tmpdir(), 'text-fit-crop-test-'));
    const first = join(dir, 'first.png');
    try {
      writeFileSync(first, 'stale crop');
      await expect(captureSweepCrop(page, null, first, options, log)).resolves.toBeNull();
      expect(existsSync(first)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    await expect(captureSweepCrop(page, null, 'second.png', options, log)).resolves.toEqual(clip);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('first.png'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('screenshot timed out'));
    expect(screenshot).toHaveBeenCalledTimes(2);
  });
});

it('updates all findings for a recrop, including findings carried from eye review', () => {
  const clip = { x: 1, y: 2, width: 100, height: 20 };
  const recoveredClip = { ...clip, x: 5 };
  const findings = [
    { id: 'failed', source: 'eye', clip: { ...clip } },
    { id: 'failed', source: 'detector', clip: { ...clip } },
    { id: 'recovered', source: 'eye', clip: null },
    { id: 'other', source: 'eye', clip },
  ];
  applyRecropClips(
    findings,
    new Map([
      ['failed', null],
      ['recovered', recoveredClip],
    ]),
  );
  expect(findings.map((finding) => finding.clip)).toEqual([null, null, recoveredClip, clip]);
});
