import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs harness module, no declarations
import { errorText } from '../e2e/harness-error-text.mjs';

describe('the error text a failed scenario prints', () => {
  it('shows every error inside an AggregateError with its stack', () => {
    const primary = new Error('no resynced after the core restart');
    const cleanup = Object.assign(new Error('Command failed: hc server stop'), {
      code: 1,
      stderr: 'hc: no server is running',
    });
    const text = errorText(
      new AggregateError([primary, cleanup], 'server runtime e2e and cleanup failed'),
    );
    expect(text).toContain('server runtime e2e and cleanup failed');
    expect(text).toContain('no resynced after the core restart');
    expect(text).toContain('hc: no server is running');
    expect(text.match(/e2e-harness-error-text\.test\.ts/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('reaches the cause of an error in a nested aggregate', () => {
    const inner = new Error('inner', { cause: new Error('the root cause') });
    expect(errorText(new AggregateError([new AggregateError([inner], 'mid')], 'top'))).toContain(
      'the root cause',
    );
  });
});
