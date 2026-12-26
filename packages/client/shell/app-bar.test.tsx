// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Directory } from '../../protocol/network/directory';
import { AccountMenu } from './account-menu';
import { AppBar } from './app-bar';
import { type Where, whereIs } from './location';
import { UpdateIcon } from './update-icon';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});
const render = (el: React.JSX.Element) => act(async () => root.render(el));
/** What it reads as: without the decorative submenu arrow. */
const words = (el: Element) => (el.querySelector('.ctxmenu__label') ?? el).textContent ?? '';
const button = (name: string | RegExp) => {
  const found = [...document.querySelectorAll<HTMLElement>('button, [role^="menuitem"]')].find(
    (el) => {
      const label = el.getAttribute('aria-label') ?? words(el);
      return typeof name === 'string' ? label === name : name.test(label);
    },
  );
  if (!found) throw new Error(`no ${name}`);
  return found;
};
const click = (el: HTMLElement) => act(async () => el.click());
const rows = () => [...document.querySelectorAll('[role^="menuitem"]')].map(words);

const bar = (where: Where, over: Partial<ComponentProps<typeof AppBar>> = {}) => (
  <AppBar
    where={where}
    searchHint="Ctrl+P"
    onSearch={() => {}}
    onBack={() => {}}
    onForward={() => {}}
    canBack
    canForward={false}
    mac={false}
    {...over}
  />
);

describe('app bar', () => {
  it('picking another agent changes only the location', async () => {
    await render(bar({ parent: 'shop', name: 'Checkout refactor' }));
    const outside = () => {
      const copy = host.cloneNode(true) as HTMLElement;
      copy.querySelector('.location')?.remove();
      return copy.innerHTML;
    };
    const before = outside();
    expect(host.querySelector('.location')?.textContent).toBe('shop/Checkout refactor');
    await render(bar({ parent: 'infra', name: 'Deploy pipeline' }));
    expect(host.querySelector('.location')?.textContent).toBe('infra/Deploy pipeline');
    expect(outside()).toBe(before);
  });

  it('has no gear', async () => {
    await render(bar({ name: 'Agents' }));
    expect(document.querySelector('[aria-label*="ettings"]')).toBeNull();
  });

  it('the location is a button that searches everything and says so', async () => {
    const onSearch = vi.fn();
    await render(bar({ parent: 'shop', name: 'Checkout refactor' }, { onSearch }));
    const location = button('shop / Checkout refactor, Search sessions, agents, files');
    expect(location.title).toBe('Search sessions, agents, files (Ctrl+P)');
    await click(location);
    expect(onSearch).toHaveBeenCalledOnce();
  });

  it('window buttons are there except on a Mac and in a browser', async () => {
    await render(bar({ name: 'Agents' }, { mac: true }));
    expect(document.querySelector('.winctl')).toBeNull();
    await render(bar({ name: 'Agents' }, { windowButtons: false }));
    expect(document.querySelector('.winctl')).toBeNull();
    await render(bar({ name: 'Agents' }));
    expect(document.querySelector('.winctl')).not.toBeNull();
  });
});

describe('where you are', () => {
  const directory = {
    spaces: [{ id: 'sp', network: 'n', name: 'shop', owner: 'me', people: [] }],
    machines: [{ id: 'm', owner: 'me', name: 'Workstation', access: 'locked' }],
    people: [{ id: 'sam', name: 'Sam', roles: [], lastSeen: 0 }],
  } as unknown as Directory;
  const at = (place: Parameters<typeof whereIs>[0]) => whereIs(place, directory, null);

  it('names the section, and what is open in it', () => {
    expect(at({ view: 'dashboard', section: 'agents' })).toEqual({ name: 'Agents' });
    expect(at({ view: 'dashboard', section: 'agents', space: 'sp' })).toEqual({
      parent: 'Agents',
      name: 'shop',
    });
    expect(at({ view: 'dashboard', section: 'machines', machine: 'm' })).toEqual({
      parent: 'Machines',
      name: 'Workstation',
    });
    expect(at({ view: 'dashboard', section: 'people', page: { person: 'sam' } })).toEqual({
      parent: 'People',
      name: 'Sam',
    });
    expect(at({ view: 'dashboard', section: 'library', page: 'changes' })).toEqual({
      parent: 'Library',
      name: 'Changes',
    });
  });

  it('names Settings while Settings lies over either view', () => {
    const settings = { name: 'Settings' };
    expect(whereIs({ view: 'dashboard', section: 'people' }, directory, null, true)).toEqual(
      settings,
    );
    expect(whereIs({ view: 'editor', session: 's' }, null, { name: 'Notes' }, true)).toEqual(
      settings,
    );
  });

  it('names the page of Settings under it', () => {
    expect(whereIs({ view: 'dashboard', section: 'people' }, directory, null, 'General')).toEqual({
      parent: 'Settings',
      name: 'General',
    });
  });

  it('names only the section when the thing is gone', () => {
    expect(at({ view: 'dashboard', section: 'agents', space: 'gone' })).toEqual({ name: 'Agents' });
  });

  it('names the picked agent in Editor, and nothing when none is', () => {
    const agent = { parent: 'shop', name: 'Checkout refactor' };
    expect(whereIs({ view: 'editor', session: 's' }, null, agent)).toBe(agent);
    expect(whereIs({ view: 'editor', session: null }, null, null)).toBeNull();
  });
});

describe('update icon', () => {
  const update = (status: 'downloading' | 'ready' | 'idle', percent?: number) =>
    ({ type: 'updateStatus', status, percent }) as ComponentProps<typeof UpdateIcon>['status'];

  it('is there only while there is an update', async () => {
    await render(<UpdateIcon status={null} open={() => {}} />);
    expect(host.innerHTML).toBe('');
    await render(<UpdateIcon status={update('idle')} open={() => {}} />);
    expect(host.innerHTML).toBe('');
  });

  it('shows progress, then that it is ready, and opens the update', async () => {
    const open = vi.fn();
    await render(<UpdateIcon status={update('downloading', 40)} open={open} />);
    expect(host.textContent).toBe('40%');
    await render(<UpdateIcon status={update('ready')} open={open} />);
    await click(button('Update ready'));
    expect(open).toHaveBeenCalledOnce();
  });
});

describe('picture menu', () => {
  const now = new Date(2026, 11, 22, 10, 30).getTime();
  const here = { state: 'here', until: null } as const;
  const menu = (over: Partial<ComponentProps<typeof AccountMenu>> = {}) => (
    <AccountMenu
      person={{ id: 'alex', name: 'Alex' }}
      presence={here}
      setAway={() => {}}
      now={() => now}
      openSettings={() => {}}
      {...over}
    />
  );

  it('signed in: Away, Settings, Sign out', async () => {
    await render(menu({ signOut: () => {} }));
    await click(button('Alex'));
    expect(rows()).toEqual(['Away', 'Settings', 'Sign out']);
  });

  it('signed out: a blank person with Away, Settings, Sign in', async () => {
    await render(menu({ person: null, signIn: () => {} }));
    await click(button('You'));
    expect(rows()).toEqual(['Away', 'Settings', 'Sign in']);
  });

  it('Away asks for how long', async () => {
    const setAway = vi.fn();
    await render(menu({ setAway }));
    await click(button('Alex'));
    await click(button('Away'));
    await click(button('For 1 hour'));
    expect(setAway).toHaveBeenCalledWith(true, new Date(now + 3_600_000).toISOString());
  });

  it('while away the name says until when, a moon shows, and the menu brings you back', async () => {
    const setAway = vi.fn();
    const until = new Date(2026, 11, 22, 11, 30).toISOString();
    await render(menu({ setAway, presence: { state: 'away', until } }));
    const picture = button('Alex, Away until 11:30');
    expect(picture.querySelector('svg')).not.toBeNull();
    await click(picture);
    expect(rows()).toEqual(["I'm back", 'Settings']);
    await click(button("I'm back"));
    expect(setAway).toHaveBeenCalledWith(false, null);
  });

  it('leaves Away out until the service has said where you are', async () => {
    await render(menu({ presence: null }));
    await click(button('Alex'));
    expect(rows()).toEqual(['Settings']);
  });
});
