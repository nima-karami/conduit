import { describe, expect, it } from 'vitest';
import { directoryMarkState, markState } from './mark-state';

describe('the state a mark shows', () => {
  it('takes the Editor list’s words', () => {
    const states = ['blocked', 'done', 'working', 'idle', 'stopped'] as const;
    expect(states.map((s) => markState(s))).toEqual([
      'needs_you',
      'done',
      'working',
      'idle',
      'ended',
    ]);
  });

  it('takes the directory’s words', () => {
    expect(directoryMarkState('starting')).toBe('working');
    expect(directoryMarkState('checking')).toBe('working');
    expect(directoryMarkState('needs_you')).toBe('needs_you');
  });

  it('shows offline over anything the machine last said', () => {
    expect(markState('working', true)).toBe('offline');
    expect(directoryMarkState('needs_you', true)).toBe('offline');
  });
});
