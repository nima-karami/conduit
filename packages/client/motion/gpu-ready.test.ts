// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

const made: { url: string; onmessage?: () => void; onerror?: () => void; terminate(): void }[] = [];
let frames: (() => void)[] = [];
const nextFrame = () => {
  for (const frame of frames.splice(0)) frame();
};

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  made.length = 0;
  frames = [];
  vi.stubGlobal('OffscreenCanvas', class {});
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => frames.push(frame));
  vi.stubGlobal(
    'Worker',
    class {
      terminate = vi.fn();
      constructor(readonly url: string) {
        made.push(this);
      }
    },
  );
});

/** Whether it has said so yet. */
async function watched() {
  const { gpuReady } = await import('./gpu-ready');
  const said = vi.fn();
  void gpuReady().then(said);
  void gpuReady();
  return said;
}

it('asks one worker, after the page has drawn, and waits for its answer', async () => {
  const said = await watched();
  nextFrame();
  expect(made).toHaveLength(0);
  nextFrame();
  expect(made.map(({ url }) => url)).toEqual([expect.stringMatching(/gpu\.worker\.js$/)]);
  await Promise.resolve();
  expect(said).not.toHaveBeenCalled();
  made[0].onmessage?.();
  await vi.waitFor(() => expect(said).toHaveBeenCalledOnce());
  expect(made[0].terminate).toHaveBeenCalled();
});

it('does not wait for a worker that fails, or that there can be none of', async () => {
  const said = await watched();
  nextFrame();
  nextFrame();
  made[0].onerror?.();
  await vi.waitFor(() => expect(said).toHaveBeenCalledOnce());

  vi.resetModules();
  vi.stubGlobal('Worker', undefined);
  const without = await watched();
  await vi.waitFor(() => expect(without).toHaveBeenCalledOnce());
});

it('does not wait for good when the worker cannot be made', async () => {
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        throw new Error('blocked');
      }
    },
  );
  const said = await watched();
  nextFrame();
  nextFrame();
  await vi.waitFor(() => expect(said).toHaveBeenCalledOnce());
});

it('gives up on a worker that never answers', async () => {
  vi.useFakeTimers();
  try {
    const said = await watched();
    nextFrame();
    nextFrame();
    await vi.advanceTimersByTimeAsync(14_000);
    expect(said).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(said).toHaveBeenCalledOnce();
    expect(made[0].terminate).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
