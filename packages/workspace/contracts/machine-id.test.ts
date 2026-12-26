import { describe, expect, it } from 'vitest';
import { qualify, split } from './machine-id';

const machine = '3f0c8f0e-6d3b-4a58-9a55-0f2f7a3f9d11';

describe('machine-qualified ids', () => {
  it.each(['session-1', '/home/sam/app', 'C:\\Users\\sam\\app', '\\\\server\\share', '', 'a:b:c'])(
    'keeps %j whole on another machine and untouched on this one',
    (id) => {
      expect(split(qualify(machine, id))).toEqual({ machine, id });
      expect(qualify(null, id)).toBe(id);
      expect(split(id)).toEqual({ machine: null, id });
    },
  );
  it('refuses a machine that is not an id', () => {
    expect(() => qualify('../other', 'x')).toThrow();
    expect(split('machine:not-a-real-id-but-long-enough-to-try:x').machine).toBeNull();
  });
});
