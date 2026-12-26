import { describe, expect, it } from 'vitest';
import { createMachinePtys } from './machine-pty';

const mine = { backend: 'conpty', buildNumber: 19045 } as const;
const theirs = { backend: 'conpty', buildNumber: 26100 } as const;
const remote = 'machine:2bf4074b-8205-4c2c-a0cb-3256e26bf65c:s1';
const other = 'machine:9cf4074b-8205-4c2c-a0cb-3256e26bf65c:s1';
const id = '2bf4074b-8205-4c2c-a0cb-3256e26bf65c';

describe('the pseudoconsole of a terminal', () => {
  it('is the one of the machine the terminal runs on, whatever this computer is', () => {
    const fromLinux = createMachinePtys(undefined);
    fromLinux.learn(id, theirs);
    expect(fromLinux.of(remote)).toEqual(theirs);
    expect(fromLinux.of('local-session')).toBeUndefined();

    const fromWindows = createMachinePtys(mine);
    fromWindows.learn(id, null);
    expect(fromWindows.of(remote)).toBeUndefined();
    expect(fromWindows.of('local-session')).toEqual(mine);
  });

  it('is this computer’s while a machine has not said, as an older engine never does', () => {
    const ptys = createMachinePtys(mine);
    ptys.learn(id, undefined);
    expect(ptys.of(remote)).toEqual(mine);
    expect(ptys.of(other)).toEqual(mine);
  });
});
