import { act } from 'react';
import { expect, vi } from 'vitest';

/** What a place waits for is said after a second. */
export async function untilSaid(label: string): Promise<void> {
  const MS = 1100;
  await act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(MS);
    else await new Promise((resolve) => setTimeout(resolve, MS));
  });
  expect(
    [...document.querySelectorAll('[role="status"]')].map((status) => status.textContent),
  ).toContain(label);
}
