import { expect, it } from 'vitest';
import { createGuestPacer } from '../../server/network/guest-pacing';
import { GUEST_FRAME_BUDGET_BYTES, GUEST_FRAME_WINDOW_MS } from '../../src/contracts/link-protocol';

const MiB = 1024 ** 2;

it('keeps a delayed anchoring frame and later sends inside the receiver budget', () => {
  let now = 0;
  const sender = createGuestPacer(() => now);
  let receiverStart = -Infinity;
  let received = 0;
  const arrivals: number[] = [];
  for (const [index, [at, size]] of [
    [0, 16],
    [1, 15],
    [2, 15],
    [3, 1],
    [60_004, 16],
    [60_005, 16],
  ].entries()) {
    now = Math.max(now, at);
    now += sender.delay(size * MiB);
    sender.record(size * MiB);
    // The first frame anchors the receiver window after the sender has started its clock.
    const arrival = Math.max(now, 9_900 + index);
    if (arrival - receiverStart >= GUEST_FRAME_WINDOW_MS) {
      receiverStart = arrival;
      received = 0;
    }
    received += size * MiB;
    expect(received).toBeLessThanOrEqual(GUEST_FRAME_BUDGET_BYTES);
    arrivals.push(arrival);
  }
  expect(arrivals[0]).toBe(9_900);
  expect(arrivals[4]).toBeGreaterThanOrEqual(70_000);
});

it('leaves room for a full frame and control traffic in the receiver budget', () => {
  const sender = createGuestPacer(() => 0);
  sender.record(15 * MiB);
  sender.record(16 * MiB);
  expect(sender.delay(16 * MiB)).toBe(0);
  sender.record(256);
  expect(sender.delay(16 * MiB)).toBe(70_000);
});
