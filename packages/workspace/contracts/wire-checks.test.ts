import { describe, expect, it } from 'vitest';
import { isWireSessionId } from './wire-checks';

describe('isWireSessionId', () => {
  it('accepts printable ids up to the cap and refuses empty, oversized or control-bearing ones', () => {
    expect(isWireSessionId('ameq5kob37s')).toBe(true);
    expect(isWireSessionId('')).toBe(false);
    expect(isWireSessionId('a'.repeat(65))).toBe(false);
    expect(isWireSessionId('a\u0007b')).toBe(false);
    expect(isWireSessionId(42)).toBe(false);
  });
});
