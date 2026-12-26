import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { expect, it, vi } from 'vitest';
import { getMarksSnapshot, retryReviewMark, setReviewMark } from './review-marks-store';

const bus = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  emit: (_m: HostToWebview, _machine?: string): void => {},
}));

vi.mock('../bridge', () => ({
  post: (message: WebviewToHost) => bus.posted.push(message),
  subscribe: (receive: typeof bus.emit) => {
    bus.emit = receive;
    return () => {};
  },
}));

const mark = { source: 'working', path: 'app.ts', contentHash: 'a', at: '2026-12-01' };

it('sends a mark once to an older engine without write results', () => {
  vi.useFakeTimers();
  try {
    const root = '/older';
    bus.emit({ type: 'review:marks', repos: [] });
    setReviewMark(root, mark, true);
    vi.advanceTimersByTime(60_000);
    expect(bus.posted).toEqual([{ type: 'review:setMark', root, mark, on: true }]);
  } finally {
    vi.useRealTimers();
    bus.posted.length = 0;
  }
});

it('uses the same id for a missing mark reply and stops when the remote engine refuses', () => {
  vi.useFakeTimers();
  const machine = '0b8f5b3e-5a0d-4c53-9f39-0d1f2a3b4c5d';
  const root = qualify(machine, '/repo');
  try {
    bus.emit({ type: 'review:marks', repos: [], writeResults: true }, machine);
    setReviewMark(root, mark, true);
    bus.emit({ type: 'review:marks', repos: [{ root, marks: [] }], writeResults: true }, machine);
    expect(getMarksSnapshot().byRoot.get(root)).toEqual([mark]);
    const request = bus.posted[0];
    if (request.type !== 'review:setMark' || request.requestId === undefined)
      throw Error('Missing mark id');
    vi.advanceTimersToNextTimer();
    expect(bus.posted).toEqual([request, request]);
    bus.emit(
      { type: 'review:writeResult', requestId: request.requestId, status: 'refused' },
      machine,
    );
    expect(getMarksSnapshot().failures).toEqual([
      expect.objectContaining({ root, status: 'refused' }),
    ]);
    vi.advanceTimersByTime(60_000);
    expect(bus.posted).toEqual([request, request]);
    retryReviewMark(request.requestId);
    const retry = bus.posted[2];
    if (retry.type !== 'review:setMark' || retry.requestId === undefined)
      throw Error('Missing retry id');
    expect(retry.requestId).not.toBe(request.requestId);
    bus.emit({ type: 'review:writeResult', requestId: retry.requestId, status: 'saved' }, machine);
    expect(getMarksSnapshot().failures).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});
