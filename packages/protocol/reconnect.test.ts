import { expect, it } from 'vitest';
import { reconnectDelay, recoveryDelay } from './reconnect';

it('spreads retries across the upper half of each window, including at saturation', () => {
  const windows = [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000];
  for (const [attempt, window] of windows.entries()) {
    expect(reconnectDelay(attempt, () => 0)).toBe(window / 2);
    expect(reconnectDelay(attempt, () => 0.5)).toBe(window * 0.75);
    expect(reconnectDelay(attempt, () => 0.999999)).toBe(window);
  }
  expect(reconnectDelay(Number.MAX_SAFE_INTEGER, () => 0)).toBe(30000);
});

it('keeps recovery retries spread between four and eight seconds at saturation', () => {
  expect(recoveryDelay(0, () => 0)).toBe(500);
  expect(recoveryDelay(20, () => 0)).toBe(4000);
  expect(recoveryDelay(20, () => 0.5)).toBe(6000);
  expect(recoveryDelay(20, () => 1)).toBe(8000);
});
