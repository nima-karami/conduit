import { describe, expect, it, vi } from 'vitest';
import { createOpenFileIntake } from '../../electron/open-file-intake';

function setup() {
  const deferred: (() => void)[] = [];
  const intake = createOpenFileIntake({ defer: (fn) => deferred.push(fn) });
  const tick = () => {
    for (const fn of deferred.splice(0)) fn();
  };
  return { intake, tick, open: vi.fn<(paths: string[]) => void>() };
}

describe('Finder open intake', () => {
  it('holds paths from before the app is ready and opens them once, together', () => {
    const { intake, tick, open } = setup();
    intake.push('/a');
    tick();
    intake.push('/b');
    intake.connect(open);
    tick();
    tick();
    expect(open.mock.calls).toEqual([[['/a', '/b']]]);
  });

  it('opens a warm path, and one Finder selection as one open', () => {
    const { intake, tick, open } = setup();
    intake.connect(open);
    tick();
    expect(open).not.toHaveBeenCalled();
    intake.push('/a');
    intake.push('/b');
    intake.push('/a');
    tick();
    expect(open.mock.calls).toEqual([[['/a', '/b']]]);
    intake.push('/a');
    tick();
    expect(open.mock.calls[1]).toEqual([['/a']]);
  });
});
