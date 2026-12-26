import { qualify } from '@conduit/workspace/contracts/machine-id';
import { describe, expect, it, vi } from 'vitest';
import { createReconnectRereads } from './reconnect-rereads';

const MACHINE = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';

describe.each([
  ['this computer', null, (path: string) => path],
  ['another machine', MACHINE, (path: string) => qualify(MACHINE, path)],
])('a new connection to %s', (_, machine, at) => {
  const open = [at('/a.png'), at('/b.pdf'), qualify(OTHER, '/c.png')];

  it('has each of its open files read once, when shown', () => {
    const reread = vi.fn();
    const rereads = createReconnectRereads(reread);
    rereads.lost(machine, open);
    rereads.back(machine);
    expect(reread).not.toHaveBeenCalled();
    rereads.show([at('/a.png'), qualify(OTHER, '/c.png')]);
    rereads.show([]);
    rereads.show([at('/a.png'), at('/b.pdf')]);
    expect(reread.mock.calls).toEqual([[at('/a.png')], [at('/b.pdf')]]);
  });

  it('waits until it is there for a file on screen', () => {
    const reread = vi.fn();
    const rereads = createReconnectRereads(reread);
    rereads.show([at('/a.png')]);
    rereads.lost(machine, open);
    rereads.lost(machine, open);
    expect(reread).not.toHaveBeenCalled();
    rereads.back(machine);
    rereads.back(machine);
    expect(reread.mock.calls).toEqual([[at('/a.png')]]);
  });
});
