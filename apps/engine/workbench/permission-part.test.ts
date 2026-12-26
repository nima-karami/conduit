import type { Principal } from '@conduit/protocol/network/access';
import { expect, it, vi } from 'vitest';
import type { PermissionPort } from '../conduit-mcp/permissions/permission-port';
import { createPermissionPart } from './permission-part';
import { localReach } from './reach';

const own: Principal = { person: 'owner', via: 'client', device: 'phone' };
const guest: Principal = { ...own, person: 'guest' };
const agent: Principal = { person: 'owner', via: 'agent', device: 'desktop', session: 's' };
function setup(who: Principal | 'local') {
  let owner = 'owner';
  const emit = vi.fn();
  const run = vi.fn<PermissionPort['run']>();
  const subscribe = vi.fn<PermissionPort['subscribe']>(() => vi.fn());
  const part = createPermissionPart({
    who,
    machine: () => 'here',
    emit,
    permissions: { run, subscribe },
    access: {
      decide: (caller, action, on) =>
        caller.person === owner &&
        action === 'machine.settings' &&
        on.kind === 'machine' &&
        on.id === 'here'
          ? { ok: true, files: 'owner' }
          : { ok: false, error: 'no_access' },
    },
  });
  const ask = (op: unknown = { op: 'native.get' }) =>
    part.call(
      'permissions',
      [op],
      localReach(() => []),
    );
  const news = { type: 'permissions:changed', revs: { native: '2' } } as const;
  const tell = () => subscribe.mock.calls[0][0](news);
  return {
    run,
    emit,
    ask,
    tell,
    part,
    giveAway: () => {
      owner = 'guest';
    },
  };
}
it.each([guest, agent])(
  'refuses $person via $via even when an agent may change ordinary settings',
  (who) => {
    const t = setup(who);
    expect(() => t.ask()).toThrow();
    t.tell();
    expect(t.emit).not.toHaveBeenCalled();
    expect(t.run).not.toHaveBeenCalled();
  },
);
it('checks ownership on every call and every event', () => {
  const t = setup(own);
  expect(() => t.ask({ op: 'native.get', device: 'desktop' })).toThrow();
  t.ask();
  expect(t.run).toHaveBeenCalledWith('phone', { op: 'native.get' });
  t.tell();
  t.giveAway();
  expect(() => t.ask()).toThrow();
  t.tell();
  expect(t.emit).toHaveBeenCalledOnce();
  expect(t.run).toHaveBeenCalledOnce();
});

it('withholds permission request details and answers from a guest or agent', () => {
  const get = { op: 'requests.get', state: 'open', cursor: null } as const;
  const deny = { op: 'requests.answer', id: 'p1', answer: { outcome: 'denied' } } as const;
  for (const who of [guest, agent]) {
    const t = setup(who);
    expect(() => t.ask(get)).toThrow('Only the owner');
    expect(() => t.ask(deny)).toThrow('Only the owner');
    t.tell();
    expect(t.run).not.toHaveBeenCalled();
    expect(t.emit).not.toHaveBeenCalled();
  }

  const t = setup(own);
  t.ask(get);
  t.ask(deny);
  expect(t.run.mock.calls).toEqual([
    ['phone', get],
    ['phone', deny],
  ]);
  t.giveAway();
  expect(() => t.ask(get)).toThrow('Only the owner');
  expect(() => t.ask(deny)).toThrow('Only the owner');
  t.tell();
  expect(t.emit).not.toHaveBeenCalled();
});
