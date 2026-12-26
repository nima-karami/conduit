import { describe, expect, it, vi } from 'vitest';
import { createViewers, type Viewer, wantedBy } from './viewers';

function setup() {
  let time = 0;
  let holder: { person: string; device: string } | null = null;
  let local: number | null = null;
  const removed = vi.fn();
  const viewers = createViewers({
    now: () => ++time,
    controller: () => holder,
    local: () => local,
    removed,
  });
  const may = new Set<string>();
  const add = (person: string, device: string, over: Partial<Viewer> = {}) => {
    may.add(device);
    const window = viewers.add({
      person,
      device,
      owner: () => person === 'owner',
      may: () => may.has(device),
      shows: () => true,
      send: vi.fn(),
      ...over,
    });
    return window;
  };
  return {
    viewers,
    add,
    may,
    removed,
    hold(person: string, device: string) {
      holder = { person, device };
    },
    release() {
      holder = null;
    },
    window(id: number | null) {
      local = id;
    },
    choose: (session = 's', action?: Parameters<typeof wantedBy>[1]) =>
      viewers.choose(wantedBy(session, action)),
  };
}

describe('who is shown what an agent opens', () => {
  it('keeps today’s answer with no other device: this computer’s window, else nobody', () => {
    const s = setup();
    expect(s.choose()).toBeNull();
    s.window(3);
    expect(s.choose()).toBe(3);
    // Held at this computer's own Desktop, which is no channel's device.
    s.hold('owner', 'engine');
    expect(s.choose()).toBe(3);
  });

  it('asks a window only once it has said it is one', () => {
    const s = setup();
    const tab = s.add('owner', 'phone');
    expect(s.choose()).toBeNull();
    tab.focus(false);
    expect(s.choose()).toBe(tab.id);
    expect(tab.id).toBeLessThan(0);
  });

  it('takes the last focused tab of whoever holds Control, before this computer’s window', () => {
    const s = setup();
    s.window(3);
    const first = s.add('sam', 'laptop');
    const second = s.add('sam', 'laptop');
    first.focus(true);
    second.focus(true);
    expect(s.choose()).toBe(3);
    s.hold('sam', 'laptop');
    expect(s.choose()).toBe(second.id);
    first.focus(true);
    second.focus(false);
    expect(s.choose()).toBe(first.id);
    // Another device of the same person doesn't hold it.
    s.hold('sam', 'phone');
    expect(s.choose()).toBe(3);
  });

  it('then this computer’s window, then the owner’s last focused one, and no other person’s', () => {
    const s = setup();
    const phone = s.add('owner', 'phone');
    const laptop = s.add('owner', 'laptop');
    const guest = s.add('sam', 'sams');
    laptop.focus(true);
    phone.focus(true);
    guest.focus(true);
    expect(s.choose()).toBe(phone.id);
    laptop.focus(true);
    expect(s.choose()).toBe(laptop.id);
    s.window(3);
    expect(s.choose()).toBe(3);
  });

  it('never one that may not, and chooses again once the right is gone', () => {
    const s = setup();
    const guest = s.add('sam', 'sams');
    const mine = s.add('owner', 'phone');
    guest.focus(true);
    mine.focus(true);
    s.hold('sam', 'sams');
    expect(s.choose()).toBe(guest.id);
    s.may.delete('sams');
    expect(s.choose()).toBe(mine.id);
    s.may.delete('phone');
    expect(s.choose()).toBeNull();
  });

  it('ends an agent only at its owner’s windows', () => {
    const s = setup();
    const guest = s.add('sam', 'sams');
    guest.focus(true);
    s.hold('sam', 'sams');
    expect(s.choose('lead', { kind: 'closeSession', target: 's' })).toBeNull();
  });

  it('forgets a window that closes, and ends what waits for it', () => {
    const s = setup();
    const tab = s.add('owner', 'phone');
    tab.focus(true);
    tab.remove();
    tab.focus(true);
    expect(s.choose()).toBeNull();
    expect(s.removed).toHaveBeenCalledExactlyOnceWith(tab.id);
  });
});

it('names the files each action opens', () => {
  expect(
    wantedBy('s', {
      kind: 'openReview',
      source: { kind: 'working', scope: 'all', repoRoot: '/repo' },
    }).paths,
  ).toEqual(['/repo']);
  expect(wantedBy('s', { kind: 'openUrl', url: 'http://x', focus: true }).paths).toEqual([]);
  expect(wantedBy('s', { kind: 'closeFiles', paths: 'all' }).paths).toEqual([]);
});
