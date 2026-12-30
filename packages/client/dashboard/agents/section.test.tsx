// @vitest-environment jsdom
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { untilSaid } from '../../loading/said.testing';

const h = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  listeners: new Set<(message: HostToWebview) => void>(),
  setUp: vi.fn<(machine: string | null) => Promise<unknown>>(async () => null),
}));
vi.mock('../../bridge', () => ({
  agentSetupStatus: () => h.setUp(null),
  callsOn: (machine: string) => ({
    config: async () => {
      const status = await h.setUp(machine);
      return status
        ? { ok: true, result: { op: 'setup', rev: '1', status } }
        : { ok: false, error: 'no_answer', message: '' };
    },
  }),
  post: (m: WebviewToHost) => h.posted.push(m),
  subscribe: (listener: (message: HostToWebview) => void) => {
    h.listeners.add(listener);
    return () => h.listeners.delete(listener);
  },
}));

import { __resetToastsForTest, getToastsSnapshot } from '../../overlays/toast-store';
import { DashboardFrame } from '../../shell/dashboard-frame';
import type { DashboardPlace } from '../../shell/navigation';
import {
  DialogsContext,
  type Navigation,
  NavigationContext,
  NetworkStoreContext,
} from '../../shell/seams';
import {
  type CloudReply,
  createFakeNetwork,
  demoCloud,
  demoDirectory,
  MACHINES,
  PEOPLE,
  SPACES,
  withOffline,
} from '../network.fake';
import { AGENTS_STR } from './agents-strings';
import { agentsSection } from './section';
import { agentId } from './travelling-row';

let width = 1440;
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.isSecureContext ??= false;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = (query: string) => {
    const [, bound, px] = /\((min|max)-width: ([\d.]+)px\)/.exec(query) ?? [];
    return {
      matches: bound === 'min' ? width >= Number(px) : width <= Number(px),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as MediaQueryList;
  };
});

const AGENTS: DashboardPlace = { view: 'dashboard', section: 'agents' };
const SHOP: DashboardPlace = { view: 'dashboard', section: 'agents', space: SPACES.shop };
const INFRA: DashboardPlace = { view: 'dashboard', section: 'agents', space: SPACES.infra };
const go = vi.fn();
let root: Root;
let host: HTMLElement;
type Network = ReturnType<typeof createFakeNetwork>;

let goTo: Navigation['go'];
function Frame({ network, first }: { network: Network; first: DashboardPlace }) {
  const [place, setPlace] = useState(first);
  const navigation: Navigation = {
    place,
    go(to) {
      go(to);
      if (to.view === 'dashboard' && to.section === 'agents') setPlace(to);
    },
    back() {},
    forward() {},
  };
  goTo = navigation.go;
  return (
    <NetworkStoreContext value={network.store}>
      <NavigationContext value={navigation}>
        <DialogsContext value={network.dialogs}>
          <DashboardFrame
            place={place}
            shown
            tools={{ needsYou: null, you: null }}
            sections={[agentsSection]}
          />
        </DialogsContext>
      </NavigationContext>
    </NetworkStoreContext>
  );
}
const show = (network = createFakeNetwork(), first = AGENTS) =>
  act(async () => root.render(<Frame network={network} first={first} />));

beforeEach(() => {
  width = 1440;
  localStorage.clear();
  h.posted.length = 0;
  go.mockClear();
  __resetToastsForTest();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  // One left without an answer would run out in the middle of a later test.
  for (const message of h.posted)
    if ('requestId' in message)
      for (const listener of [...h.listeners])
        listener({
          type: 'session:opResult',
          requestId: message.requestId,
          ok: true,
        } as HostToWebview);
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

const main = () => document.querySelector('main') as HTMLElement;
const titles = (within: ParentNode = main()) =>
  [...within.querySelectorAll('.agent-row__title')].map((el) => el.textContent);
const row = (title: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('.agent-row')].find(
    (el) => el.querySelector('.agent-row__title')?.textContent === title,
  );
  if (!found) throw new Error(`no row ${title}`);
  return found;
};
const named = (name: string, within: ParentNode = document) => {
  const found = [...within.querySelectorAll<HTMLElement>('button, input')].find(
    (el) => (el.getAttribute('aria-label') ?? el.textContent)?.trim() === name,
  );
  if (!found) throw new Error(`no control ${name}`);
  return found;
};
const click = (el: HTMLElement) =>
  act(async () => {
    el.click();
  });
const key = (el: Element, name: string, init: KeyboardEventInit = {}) =>
  act(async () => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }),
    );
  });
const type = (el: HTMLElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const menuItem = (label: string) => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('.ctxmenu__item')].find(
    (el) => el.textContent?.replace('▸', '').trim() === label,
  );
  if (!found) throw new Error(`no menu item ${label}`);
  return found;
};
const openMenu = (title: string) =>
  act(async () => {
    row(title).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  });
const grid = () => main().querySelector('.dtable') as HTMLElement;
const choice = (label: string) => {
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitemcheckbox"]'),
  ].find((el) => el.textContent?.startsWith(label));
  if (!found) throw new Error(`no choice ${label}`);
  return found;
};
/** A choice under one heading of "Sort and group", which stays open for the next. */
const viewBy = async (heading: 'Sort' | 'Group', label: string) => {
  const button = named('Sort and group', main());
  await click(button);
  const section = [...document.querySelectorAll('.viewmenu__section')].find(
    (el) => el.querySelector('.viewmenu__label')?.textContent === heading,
  );
  const found = [...(section?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])].find(
    (el) => el.textContent?.startsWith(label),
  );
  if (!found) throw new Error(`no ${heading} ${label}`);
  await click(found);
  await click(button);
};
const groupBy = (label: string) => viewBy('Group', label);
const fromMore = async (label: string) => {
  await click(named('More', main().querySelector('header') as HTMLElement));
  await click(menuItem(label));
};
const sortBy = (label: string) =>
  click(
    [...main().querySelectorAll<HTMLElement>('.dtable__head button')].find(
      (el) => el.textContent === label,
    ) as HTMLElement,
  );
const headings = () =>
  [...main().querySelectorAll('.dtable__group')].map((el) => el.getAttribute('aria-label'));
const columns = () =>
  [...main().querySelectorAll('[role="columnheader"]')].map((el) => el.textContent);
/** The titles under each heading. */
const grouped = () => {
  const found: [string | null, ...(string | null)[]][] = [];
  for (const el of main().querySelectorAll('.dtable__body > [data-key]'))
    if (el.matches('.dtable__group')) found.push([el.getAttribute('aria-label')]);
    else found.at(-1)?.push(el.querySelector('.agent-row__title')?.textContent ?? null);
  return found;
};
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');

describe('the Agents page', () => {
  it('is one table, whoever needs you first and then the newest', async () => {
    await show();
    expect(columns()).toEqual(['Agent', 'Space', 'Parent', 'Machine', 'Person', 'Active']);
    expect(titles()).toEqual([
      'Payment tests',
      'Checkout refactor',
      'Cart page',
      'Search index',
      'Deploy pipeline',
      'Log cleanup',
      'Docs site',
    ]);
    expect(headings()).toEqual([]);
    expect(grid().getAttribute('role')).toBe('grid');
    expect(row('Payment tests').querySelector('[aria-label="Needs you"]')).not.toBeNull();
    expect(row('Payment tests').querySelector('[data-column="lead"]')?.textContent).toBe(
      'Checkout refactor',
    );
  });

  it('says who each agent belongs to', async () => {
    await show();
    const person = (title: string) =>
      row(title).querySelector('[data-column="person"] span:last-child')?.textContent;
    expect(person('Search index')).toBe('Sam');
    expect(person('Checkout refactor')).toBe('You');
  });

  it('opens an agent by its machine, and one on this computer by its own id', async () => {
    await show(createFakeNetwork({ thisMachine: MACHINES.laptop }));
    await click(row('Payment tests'));
    expect(go).toHaveBeenLastCalledWith({
      view: 'editor',
      session: qualify(MACHINES.workstation, 'payment'),
    });
    await click(row('Checkout refactor'));
    expect(go).toHaveBeenLastCalledWith({ view: 'editor', session: 'checkout' });
  });

  it('each row says its agent’s state once, on its mark', async () => {
    await show(createFakeNetwork());
    const said = row('Payment tests').querySelectorAll('.live-mark[role="img"]');
    expect(said).toHaveLength(1);
    expect(Object.values(AGENTS_STR.states)).toContain(said[0].getAttribute('aria-label'));
  });

  it('an offline machine dims its rows and moves nothing, and is said once', async () => {
    const network = createFakeNetwork();
    await show(network);
    const before = titles();
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    await act(async () => network.set(withOffline(demoDirectory, MACHINES.mac)));
    await act(async () => vi.advanceTimersByTime(50));
    vi.useRealTimers();
    expect(titles()).toEqual(before);
    expect(row('Cart page').dataset.offline).toBe('true');
    expect(row('Cart page').querySelector('[aria-label="Mac is offline"]')).not.toBeNull();
    expect(row('Payment tests').dataset.offline).toBeUndefined();
    expect(main().querySelector('[aria-live="polite"]')?.textContent).toBe('Mac is offline');
  });

  it('without the Cloud the last list stays, under one line', async () => {
    const network = createFakeNetwork();
    await show(network);
    await act(async () => network.set(demoDirectory, 'offline'));
    expect(titles()).toHaveLength(7);
    expect(main().querySelector('.cloud-page__banner')?.textContent).toContain(
      'Can’t reach Conduit Cloud',
    );
  });

  it('shows skeleton rows first, then the first machine to add, then that there are no agents', async () => {
    const network = createFakeNetwork({ directory: null, status: 'loading' });
    await show(network);
    expect(main().querySelector('[aria-busy="true"] .still-water__under')).not.toBeNull();
    await untilSaid('Loading agents');
    const empty = { ...demoDirectory, sessions: [], spaces: [], machines: [] };
    await act(async () => network.set(empty, 'online'));
    await click(named('Add your first machine'));
    expect(go).toHaveBeenLastCalledWith({ view: 'dashboard', section: 'machines' });
    await act(async () => network.set({ ...empty, machines: demoDirectory.machines }));
    expect(main().textContent).toContain('No agents');
  });

  it('with no machine yet, spaces grouped by still list under the first machine to add', async () => {
    const network = createFakeNetwork();
    await show(network);
    await groupBy('Space');
    await act(async () => network.set({ ...demoDirectory, sessions: [], machines: [] }));
    expect(main().querySelector('.agents-page__first')?.textContent).toBe('Add your first machine');
    expect(headings()).toEqual(['infra', 'shop']);
  });

  it('a phone says there are no agents yet and offers the one next step', async () => {
    width = 390;
    const empty = { ...demoDirectory, sessions: [], spaces: [] };
    const network = createFakeNetwork({ directory: empty });
    await show(network);
    const body = () => main().querySelector('.emptystate');
    expect(body()?.textContent).toBe('No agents yetNew agent');
    await act(async () => network.set({ ...empty, machines: [] }));
    expect(body()?.textContent).toBe('No agents yetAdd your first machine');
    width = 1440;
  });

  it('500 agents draw only the rows near the view', async () => {
    const [one] = demoDirectory.sessions;
    const sessions = Array.from({ length: 500 }, (_, i) => ({
      ...one,
      session: `s${i}`,
      title: `Agent ${i}`,
    }));
    await show(createFakeNetwork({ directory: { ...demoDirectory, sessions } }));
    expect(titles().length).toBeLessThan(80);
  });
});

describe('sorting by a column', () => {
  const sorted = () =>
    [...main().querySelectorAll('[role="columnheader"]')]
      .filter((el) => el.getAttribute('aria-sort') !== 'none')
      .map((el) => [
        el.textContent,
        el.getAttribute('aria-sort'),
        el.querySelector('.lucide-arrow-up') ? 'up' : 'down',
      ]);

  it('newest points down and A first points up; again turns it round', async () => {
    await show();
    expect(sorted()).toEqual([['Active', 'descending', 'down']]);
    await sortBy('Agent');
    expect(sorted()).toEqual([['Agent', 'ascending', 'up']]);
    expect(titles()).toEqual([
      'Cart page',
      'Checkout refactor',
      'Deploy pipeline',
      'Docs site',
      'Log cleanup',
      'Payment tests',
      'Search index',
    ]);
    await sortBy('Agent');
    expect(sorted()).toEqual([['Agent', 'descending', 'down']]);
    expect(titles()[0]).toBe('Search index');
    await sortBy('Active');
    await sortBy('Active');
    expect(sorted()).toEqual([['Active', 'ascending', 'up']]);
    // Whoever needs you stays first.
    expect(titles().slice(0, 2)).toEqual(['Payment tests', 'Docs site']);
  });

  it('is kept on this device for each page, and not in the preferences', async () => {
    const network = createFakeNetwork();
    await show(network);
    await sortBy('Agent');
    await act(async () => goTo(SHOP));
    expect(sorted()).toEqual([['Active', 'descending', 'down']]);
    await sortBy('Machine');
    await act(async () => root.unmount());
    root = createRoot(host);
    await show(network);
    expect(sorted()).toEqual([['Agent', 'ascending', 'up']]);
    expect(network.store.preferences()?.spaces).toEqual({});
  });

  it.each([
    'not json',
    '{"agents":{"sort":{"column":"age","reversed":false},"group":"none","hidden":[]}}',
  ])('falls back to the default from %s', async (kept) => {
    localStorage.setItem('conduit.agents.view', kept);
    await show();
    expect(sorted()).toEqual([['Active', 'descending', 'down']]);
  });
});

describe('grouping', () => {
  it('by space, by name, each with its count and the column left out', async () => {
    await show();
    await groupBy('Space');
    expect(headings()).toEqual(['infra', 'shop']);
    expect(columns()).not.toContain('Space');
    expect([...main().querySelectorAll('.dtable__count')].map((el) => el.textContent)).toEqual([
      '3',
      '4',
    ]);
    await click(named('shop', main()));
    expect(go).toHaveBeenLastCalledWith(SHOP);
  });

  it('keeps empty spaces unless filtering, and agents in none come last', async () => {
    const sessions = demoDirectory.sessions.map((entry) =>
      entry.space === SPACES.infra ? { ...entry, space: null } : entry,
    );
    await show(createFakeNetwork({ directory: { ...demoDirectory, sessions } }));
    await groupBy('Space');
    expect(headings()).toEqual(['infra', 'shop', 'No space']);
    await click(named('Filter', main()));
    await click(choice('Codex'));
    expect(headings()).toEqual(['shop', 'No space']);
  });

  it('by lead is a tree under the topmost lead, the rest last', async () => {
    const sessions = [
      ...demoDirectory.sessions,
      {
        ...demoDirectory.sessions[0],
        session: 'deeper',
        title: 'Deeper',
        openedBy: { machine: MACHINES.workstation, session: 'payment' },
      },
    ];
    await show(createFakeNetwork({ directory: { ...demoDirectory, sessions } }));
    await groupBy('Parent');
    expect(grid().getAttribute('role')).toBe('treegrid');
    expect(grouped()).toEqual([
      ['Checkout refactor', 'Checkout refactor', 'Payment tests', 'Deeper', 'Cart page'],
      ['Deploy pipeline', 'Deploy pipeline', 'Log cleanup'],
      ['No parent', 'Search index', 'Docs site'],
    ]);
    const indent = (title: string) =>
      row(title).querySelector<HTMLElement>('.agent-table__name')?.style.paddingInlineStart;
    expect([indent('Checkout refactor'), indent('Payment tests'), indent('Deeper')]).toEqual([
      '10px',
      '10px',
      '40px',
    ]);
    expect(row('Deeper').getAttribute('aria-level')).toBe('3');
    await click(named('Filter', main()));
    await click(choice('Codex'));
    expect(grouped()).toEqual([
      ['Checkout refactor', 'Payment tests', 'Cart page'],
      ['Deploy pipeline', 'Log cleanup'],
    ]);
  });

  it.each([
    ['Machine', ['Laptop', 'Mac', 'Sam’s laptop', 'Workstation']],
    ['Person', ['Sam', 'You']],
    ['State', ['Needs you', 'Working', 'Idle']],
    ['Program', ['Claude Code', 'Codex']],
    ['None', []],
  ])('by %s', async (label, expected) => {
    await show();
    await groupBy(label);
    expect(headings()).toEqual(expected);
    expect(titles()).toHaveLength(7);
  });

  it('folds a group and keeps it folded while another page is seen', async () => {
    await show();
    await groupBy('Space');
    await click(named('Agents in shop', main()));
    expect(titles()).toEqual(['Deploy pipeline', 'Log cleanup', 'Docs site']);
    expect(named('Agents in shop', main()).getAttribute('aria-expanded')).toBe('false');
    await act(async () => goTo(SHOP));
    await act(async () => goTo(AGENTS));
    expect(titles()).toHaveLength(3);
  });
});

describe('columns', () => {
  it('are ticked in the menu, which stays open', async () => {
    await show();
    await fromMore('Program');
    await click(menuItem('Person'));
    expect(choice('Program').getAttribute('aria-checked')).toBe('true');
    expect(choice('Person').getAttribute('aria-checked')).toBe('false');
    expect(columns()).toEqual(['Agent', 'Space', 'Parent', 'Machine', 'Program', 'Active']);
    expect(row('Cart page').querySelector('[data-column="program"]')?.textContent).toBe('Codex');
  });

  it('a space’s cell opens the space and not the agent', async () => {
    await show();
    await click(named('infra', row('Docs site')));
    expect(go.mock.calls).toEqual([[INFRA]]);
    expect(columns()).not.toContain('Space');
  });
});

describe('a narrow table', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [1100, ['Agent', 'Space', 'Parent', 'Machine', 'Person', 'Program', 'Active']],
    [1000, ['Agent', 'Space', 'Parent', 'Machine', 'Person', 'Active']],
    [900, ['Agent', 'Space', 'Parent', 'Machine', 'Active']],
    [800, ['Agent', 'Space', 'Parent', 'Machine']],
    [600, ['Agent', 'Space', 'Machine']],
    [460, ['Agent', 'Machine']],
    [400, ['Agent']],
  ])('%i px wide shows %j', async (wide, expected) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains('dtable') ? wide : 0;
    });
    await show();
    await fromMore('Program');
    expect(columns()).toEqual(expected);
  });
});

describe('the phone’s list', () => {
  beforeEach(() => {
    width = 390;
  });

  it('keeps its two-line rows under their spaces, sorted and grouped from the header', async () => {
    const network = createFakeNetwork();
    await show(network);
    expect(main().querySelector('.dtable')).toBeNull();
    expect([...main().querySelectorAll('.agents-page__group')].map((el) => titles(el))).toEqual([
      ['Checkout refactor', 'Payment tests', 'Cart page', 'Search index'],
      ['Deploy pipeline', 'Log cleanup', 'Docs site'],
    ]);
    await click(named('Filter', main()));
    await click(choice('Machine'));
    expect(main().querySelectorAll('.agents-page__block').length).toBeGreaterThan(1);
    await act(async () => root.unmount());
    root = createRoot(host);
    await show(network);
    expect(main().querySelectorAll('.agents-page__block').length).toBeGreaterThan(1);
    expect(network.store.preferences()?.spaces).toEqual({});
  });
});

describe('the offer of a passkey', () => {
  const cloud: CloudReply = (route, request) =>
    route === 'GET account' ? { ok: true, value: { passkeys: [] } } : demoCloud(route, request);
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('PublicKeyCredential', { parseRequestOptionsFromJSON() {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('comes above the agents', async () => {
    await show(createFakeNetwork({ cloud }));
    const offer = main().querySelector('.passkey-offer');
    const first = main().querySelector('.agents-page');
    if (!offer || !first) throw new Error('no offer, or no agents');
    expect(offer.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('isn’t on a space’s page', async () => {
    await show(createFakeNetwork({ cloud }), SHOP);
    expect(main().querySelector('.passkey-offer')).toBeNull();
  });
});

describe('keyboard', () => {
  const current = () => document.getElementById(grid().getAttribute('aria-activedescendant') ?? '');
  const name = () => current()?.querySelector('.agent-row__title')?.textContent;

  it('arrows move, Left goes to the lead, Enter opens and the menu key opens the menu', async () => {
    await show();
    await groupBy('Parent');
    await act(async () => grid().focus());
    expect(name()).toBe('Checkout refactor');
    await key(grid(), 'ArrowDown');
    await key(grid(), 'ArrowDown');
    expect(name()).toBe('Cart page');
    await key(grid(), 'ArrowLeft');
    expect(name()).toBe('Checkout refactor');
    await key(grid(), 'ArrowRight');
    expect(name()).toBe('Payment tests');
    await key(grid(), 'End');
    expect(name()).toBe('Docs site');
    await key(grid(), 'Enter');
    expect(go).toHaveBeenLastCalledWith({
      view: 'editor',
      session: qualify(MACHINES.mac, 'docs'),
    });
    await key(grid(), 'F10', { shiftKey: true });
    expect(menuItem('Open')).toBeDefined();
  });

  it('leaves a column name its own keys', async () => {
    await show();
    await act(async () => grid().focus());
    await key(main().querySelector('.dtable__head button') as Element, 'Enter');
    expect(go).not.toHaveBeenCalled();
  });

  it('names the row it moved to at once, however far away that row is', async () => {
    const [one] = demoDirectory.sessions;
    const sessions = Array.from({ length: 500 }, (_, i) => ({
      ...one,
      session: `s${i}`,
      title: `Agent ${i}`,
    }));
    await show(createFakeNetwork({ directory: { ...demoDirectory, sessions } }));
    await act(async () => grid().focus());
    await key(grid(), 'End');
    expect(current()?.getAttribute('aria-rowindex')).toBe('501');
    expect(current()?.dataset.cursor).toBe('true');
    await key(grid(), 'Home');
    expect(current()?.getAttribute('aria-rowindex')).toBe('2');
    expect(titles().length).toBeLessThan(80);
  });
});

describe('search, filter and view', () => {
  it('sorts from the header too, and the same choice again turns it round', async () => {
    await show();
    await viewBy('Sort', 'Agent');
    const names = titles();
    expect(names).toEqual([...names].sort((a, b) => String(a).localeCompare(String(b))));
    await viewBy('Sort', 'Agent');
    expect(titles()).toEqual(names.reverse());
  });

  it('search narrows, and Clear filters brings everything back', async () => {
    await show();
    await click(named('Search', main()));
    await type(named('Search Agents'), 'payment');
    expect(titles()).toEqual(['Payment tests']);
    await type(named('Search Agents'), 'zzz');
    expect(main().textContent).toContain('Nothing matches');
    await click(named('Clear filters'));
    expect(titles()).toHaveLength(7);
  });

  it('each place keeps its own filter', async () => {
    await show();
    await click(named('Search', main()));
    await type(named('Search Agents'), 'payment');
    await act(async () => goTo(SHOP));
    expect(titles()).toHaveLength(4);
    await click(document.querySelector<HTMLElement>('.dash__item') as HTMLElement);
    expect(titles()).toEqual(['Payment tests']);
  });

  it('a space offers the filters its board shows, and only values that are there', async () => {
    await show(undefined, SHOP);
    await click(named('Filter', main()));
    const text = document.body.textContent ?? '';
    for (const word of ['Person', 'Machine', 'State', 'Library type', 'Note', 'Skill'])
      expect(text).toContain(word);
    expect(text).not.toContain('Idle');
    expect(text).not.toContain('Network');
  });

  it('filters by agent program, whichever way an engine names it', async () => {
    const sessions = demoDirectory.sessions.map((entry) =>
      entry.session === 'cart' ? { ...entry, harness: 'cli:codex' } : entry,
    );
    await show(createFakeNetwork({ directory: { ...demoDirectory, sessions } }));
    await click(named('Filter', main()));
    await click(choice('Codex'));
    expect(titles().sort()).toEqual(['Cart page', 'Log cleanup', 'Payment tests']);
  });
});

describe('a space', () => {
  it('shows its agents beside its Library and people', async () => {
    await show(undefined, SHOP);
    expect(titles()).toHaveLength(4);
    const side = [...main().querySelectorAll('.agents-page__item')].map((el) => el.textContent);
    expect(side).toEqual(['payment-rules.md', 'test-accounts.md', 'code-review', 'AAlex', 'SSam']);
  });

  it('hides Library when the space has none, and says when it can’t be read', async () => {
    let fails = true;
    const cloud: CloudReply = (route, request) =>
      fails ? { ok: false, error: 'timeout' } : demoCloud(route, request);
    await show(createFakeNetwork({ cloud }), SHOP);
    expect(main().textContent).toContain('Couldn’t load the Library');
    fails = false;
    await click(named('Try again'));
    expect(main().textContent).toContain('code-review');
    await act(async () => goTo(INFRA));
    expect(main().querySelector('[aria-label="Library"]')).toBeNull();
  });

  it('one that was deleted elsewhere says so', async () => {
    const network = createFakeNetwork();
    await show(network, SHOP);
    await act(async () => network.set({ ...demoDirectory, spaces: [] }));
    expect(main().textContent).toContain('This space is gone');
  });

  it('on a phone the people are in the header only', async () => {
    width = 390;
    await show(undefined, SHOP);
    expect(main().querySelector('section[aria-label="People"]')).toBeNull();
    expect(row('Payment tests').textContent).toContain('Workstation');
  });
});

describe('a row’s “…”', () => {
  const more = (title: string) => named(AGENTS_STR.menu.more(title), row(title));
  const menus = () => document.querySelectorAll('[role="menu"]');

  it.each([
    ['the table', AGENTS],
    ['a space’s list', SHOP],
  ])('in %s opens its menu, says so, and closes it on a second press', async (_, place) => {
    await show(createFakeNetwork(), place);
    const [title] = titles() as string[];
    await click(more(title));
    expect(menuItem('Open')).toBeDefined();
    expect(more(title).getAttribute('aria-expanded')).toBe('true');
    await click(more(title));
    expect(menus()).toHaveLength(0);
    expect(more(title).getAttribute('aria-expanded')).toBe('false');
  });

  it('moves to the row pressed next, and a right-click marks no button', async () => {
    await show();
    const [first, second] = titles() as string[];
    await click(more(first));
    await click(more(second));
    expect(menus()).toHaveLength(1);
    expect(more(first).getAttribute('aria-expanded')).toBe('false');
    expect(more(second).getAttribute('aria-expanded')).toBe('true');
    await openMenu(second);
    expect(more(second).getAttribute('aria-expanded')).toBe('false');
  });
});

describe('what a person can do to an agent', () => {
  it('renames in place', async () => {
    await show();
    await openMenu('Payment tests');
    await click(menuItem('Rename'));
    const field = named('Rename Payment tests');
    await type(field, '  Refund tests ');
    await key(field, 'Enter');
    expect(h.posted).toEqual([
      {
        type: 'rename',
        id: qualify(MACHINES.workstation, 'payment'),
        name: 'Refund tests',
        requestId: expect.any(Number),
      },
    ]);
    expect(go).not.toHaveBeenCalled();
  });

  it('Escape, an empty name and the same name rename nothing', async () => {
    await show();
    for (const [text, end] of [
      ['Other', 'Escape'],
      ['   ', 'Enter'],
      ['Payment tests', 'Enter'],
    ]) {
      await openMenu('Payment tests');
      await click(menuItem('Rename'));
      await type(named('Rename Payment tests'), text);
      await key(named('Rename Payment tests'), end);
    }
    expect(h.posted).toEqual([]);
  });

  it('stops only after naming the agent and its machine', async () => {
    await show();
    await openMenu('Payment tests');
    await click(menuItem('Stop'));
    expect(h.posted).toEqual([]);
    expect(dialog()?.textContent).toContain('Payment tests on Workstation will end.');
    await click(named('Stop', dialog() as HTMLElement));
    expect(h.posted).toEqual([
      { type: 'kill', id: qualify(MACHINES.workstation, 'payment'), requestId: expect.any(Number) },
    ]);
  });

  it('leaves the question about unsaved text to the Editor, and tells it whether the agent stopped', async () => {
    const network = createFakeNetwork();
    let end = async () => false;
    network.dialogs.endWithUnsavedText = (session, stop) => {
      expect(session).toBe(qualify(MACHINES.workstation, 'payment'));
      end = stop;
      return true;
    };
    await show(network);
    for (const ok of [true, false]) {
      h.posted.length = 0;
      await openMenu('Payment tests');
      await click(menuItem('Stop'));
      expect(dialog()).toBeNull();
      expect(h.posted).toEqual([]);
      const ended = end();
      const { requestId } = h.posted[0] as { requestId: number };
      await act(async () => {
        const reply = { type: 'session:opResult', requestId, ok, reason: 'server-unavailable' };
        for (const listener of [...h.listeners]) listener(reply as unknown as HostToWebview);
      });
      expect(await ended).toBe(ok);
    }
  });

  it('someone else’s agent can be opened and nothing more, and says why', async () => {
    await show();
    await openMenu('Search index');
    expect(menuItem('Open').disabled).toBe(false);
    for (const label of ['Rename', 'Move to', 'Share', 'Stop'])
      expect(menuItem(label).disabled).toBe(true);
    expect(document.querySelector('[title="Only Sam can do this"]')).not.toBeNull();
  });

  it('an agent on an offline machine can’t be renamed or stopped', async () => {
    await show(createFakeNetwork({ directory: withOffline(demoDirectory, MACHINES.mac) }));
    await openMenu('Docs site');
    expect(menuItem('Rename').disabled).toBe(true);
    expect(menuItem('Stop').disabled).toBe(true);
    expect(menuItem('Move to').disabled).toBe(false);
  });

  const drop = async (title: string, onto: string) => {
    const data = { effectAllowed: '', dropEffect: '', setData() {}, setDragImage() {} };
    const fire = (el: Element, name: string) =>
      act(async () => {
        const event = new Event(name, { bubbles: true, cancelable: true });
        Object.assign(event, { dataTransfer: data });
        el.dispatchEvent(event);
      });
    if (headings().length === 0) await groupBy('Space');
    await fire(row(title), 'dragstart');
    const target =
      [...document.querySelectorAll('.dtable__group')].find(
        (el) => el.getAttribute('aria-label') === onto,
      ) ?? row(onto);
    await fire(target, 'dragover');
    await fire(target, 'drop');
  };

  const asked = () => h.posted.filter((m) => m.type === 'session:reparent');
  it('an agent dropped on another becomes its subagent and stays in its space', async () => {
    const calls: unknown[] = [];
    const cloud: CloudReply = (route, request) => {
      if (route === 'PUT spaces/:id/sessions') calls.push(request);
      return demoCloud(route, request);
    };
    await show(createFakeNetwork({ cloud }));
    await drop('Docs site', 'Cart page');
    const docs = demoDirectory.sessions.find((s) => s.title === 'Docs site');
    const cart = demoDirectory.sessions.find((s) => s.title === 'Cart page');
    if (!docs || !cart) throw new Error('the demo lost an agent');
    expect(asked()).toMatchObject([
      { sessionIds: [agentId(docs, null)], parentId: agentId(cart, null) },
    ]);
    expect(calls).toEqual([]);
  });

  it('an agent can’t be dropped on its own subagent', async () => {
    await show();
    const below = demoDirectory.sessions.find((s) => s.openedBy);
    const above = demoDirectory.sessions.find(
      (s) => s.machine === below?.openedBy?.machine && s.session === below.openedBy.session,
    );
    if (!below || !above) throw new Error('the demo has no parent');
    await drop(above.title, below.title);
    expect(asked()).toEqual([]);
  });

  const shopPeople = demoDirectory.spaces.find((space) => space.id === SPACES.shop)?.people ?? [];
  it('a move into a shared space first says who will see it', async () => {
    const calls: unknown[] = [];
    const cloud: CloudReply = (route, request) => {
      calls.push([route, request]);
      return { ok: true, value: {} };
    };
    await show(createFakeNetwork({ cloud }));
    await drop('Docs site', 'shop');
    expect(calls).toEqual([]);
    expect(dialog()?.textContent).toContain('Everyone in shop can view this');
    expect(dialog()?.querySelector('[role="tooltip"]')?.textContent).toContain('Sam');
    await click(named('Move'));
    expect(calls).toEqual([
      [
        'PUT spaces/:id/sessions',
        {
          params: { id: SPACES.shop },
          body: {
            machine: MACHINES.mac,
            session: 'docs',
            in: true,
            people: [PEOPLE.alex, ...shopPeople],
          },
        },
      ],
    ]);
  });

  it('a move nobody new can see just happens, and a failure is said', async () => {
    await show(createFakeNetwork({ cloud: () => ({ ok: false, error: 'timeout' }) }));
    await drop('Cart page', 'infra');
    expect(dialog()).toBeNull();
    expect(getToastsSnapshot().map((toast) => toast.message)).toEqual([
      'Couldn’t move Cart page to infra',
    ]);
  });

  const moves = () => {
    const calls: unknown[] = [];
    const cloud: CloudReply = (route, request) => {
      if (route === 'PUT spaces/:id/sessions') calls.push(request);
      return demoCloud(route, request);
    };
    return { calls, cloud };
  };
  const shared = (id: string, people: string[], over: object = {}) => ({
    ...demoDirectory,
    spaces: demoDirectory.spaces.map((space) =>
      space.id === id ? { ...space, people, ...over } : space,
    ),
  });
  it('the machine is asked first about one’s own agent, and the Cloud is left alone', async () => {
    const { calls, cloud } = moves();
    const network = createFakeNetwork({ cloud });
    const moveAgent = vi.fn(() => true);
    network.dialogs.moveAgent = moveAgent;
    await show(network);
    await drop('Docs site', 'shop');
    expect(moveAgent).toHaveBeenCalledWith(
      expect.objectContaining({ machine: MACHINES.mac, session: 'docs' }),
      expect.objectContaining({ id: SPACES.shop, name: 'shop' }),
    );
    expect(dialog()).toBeNull();
    expect(calls).toEqual([]);
  });
  const moveTo = async (title: string, space: string) => {
    await openMenu(title);
    await click(menuItem('Move to'));
    return menuItem(space);
  };

  it('a space shared while the menu was open is asked about', async () => {
    const { calls, cloud } = moves();
    const network = createFakeNetwork({ cloud });
    await show(network);
    const infra = await moveTo('Cart page', 'infra');
    await act(async () => network.set(shared(SPACES.infra, [PEOPLE.jo])));
    await click(infra);
    expect(calls).toEqual([]);
    expect(dialog()?.textContent).toContain('Everyone in infra can view this');
    expect(dialog()?.querySelector('[role="tooltip"]')?.textContent).toContain('Jo');
  });

  it('someone added while it asks is named before anything moves', async () => {
    const { calls, cloud } = moves();
    const network = createFakeNetwork({ cloud, directory: shared(SPACES.infra, [PEOPLE.jo]) });
    await show(network);
    await click(await moveTo('Docs site', 'shop'));
    expect(dialog()?.textContent).toContain('Everyone in shop can view this');
    expect(dialog()?.querySelector('[role="tooltip"]')?.textContent).toContain('Sam');
    await act(async () =>
      network.set({
        ...shared(SPACES.shop, [PEOPLE.sam, PEOPLE.jo]),
      }),
    );
    await click(named('Move'));
    expect(calls).toEqual([]);
    for (const name of ['Sam', 'Jo'])
      expect(dialog()?.querySelector('[role="tooltip"]')?.textContent).toContain(name);
    await click(named('Move'));
    expect(calls).toHaveLength(1);
    expect(dialog()).toBeNull();
  });

  it('a space or an agent gone meanwhile moves nothing, and says so', async () => {
    const { calls, cloud } = moves();
    const network = createFakeNetwork({ cloud });
    await show(network);
    const infra = await moveTo('Cart page', 'infra');
    await act(async () =>
      network.set({
        ...demoDirectory,
        spaces: demoDirectory.spaces.filter(({ id }) => id !== SPACES.infra),
      }),
    );
    await click(infra);
    expect(calls).toEqual([]);
    expect(getToastsSnapshot().map((toast) => toast.message)).toEqual([
      'Couldn’t move Cart page to infra',
    ]);
  });

  it('names the new space’s owner, and nobody who could see it already', async () => {
    const directory = shared(SPACES.infra, [PEOPLE.alex, PEOPLE.sam], {
      owner: PEOPLE.jo,
    });
    await show(createFakeNetwork({ directory }));
    await click(await moveTo('Cart page', 'infra'));
    expect(dialog()?.textContent).toContain('Everyone in infra can view this');
    expect(dialog()?.querySelector('[role="tooltip"]')?.textContent).toContain('Jo');
    expect(dialog()?.textContent).not.toContain('Sam');
  });

  describe('given Control of one agent, on a machine the directory', () => {
    const given = (machine: 'omits' | 'locks') => ({
      ...demoDirectory,
      machines:
        machine === 'omits'
          ? demoDirectory.machines.filter(({ id }) => id !== MACHINES.sams)
          : demoDirectory.machines.map((entry) =>
              entry.id === MACHINES.sams
                ? {
                    id: entry.id,
                    owner: entry.owner,
                    name: entry.name,
                    access: 'locked' as const,
                  }
                : entry,
            ),
      sessions: demoDirectory.sessions.map((entry) =>
        entry.session === 'search' ? { ...entry, access: 'control' as const } : entry,
      ),
    });

    it.each(['omits', 'locks'] as const)('%s, it can be renamed and stopped', async (how) => {
      await show(createFakeNetwork({ directory: given(how) }));
      expect(row('Search index').dataset.offline).toBeUndefined();
      expect(row('Search index').querySelector('[aria-label="Working"]')).not.toBeNull();
      await openMenu('Search index');
      expect(menuItem('Rename').disabled).toBe(false);
      expect(menuItem('Move to').disabled).toBe(true);
      await click(menuItem('Stop'));
      expect(dialog()?.textContent).toContain(
        how === 'omits' ? 'Search index will end.' : 'Search index on Sam’s laptop will end.',
      );
      await click(named('Stop', dialog() as HTMLElement));
      expect(h.posted).toEqual([
        { type: 'kill', id: qualify(MACHINES.sams, 'search'), requestId: expect.any(Number) },
      ]);
    });

    it('omits, no text has a hole where a name should be', async () => {
      await show(createFakeNetwork({ directory: given('omits') }));
      expect(row('Search index').querySelector('[data-column="machine"]')?.textContent).toBe('');
      expect(row('Search index').querySelector('[data-column="machine"] svg')).toBeNull();
      await openMenu('Search index');
      expect(menuItem('Share').title || document.body.innerHTML).toContain(
        'Only its owner can do this',
      );
    });
  });

  it('takes an agent out of its space, for its person and the space’s owner only', async () => {
    const { calls, cloud } = moves();
    const network = createFakeNetwork({
      cloud: (route, request) => {
        const reply = cloud(route, request);
        return route.startsWith('PUT') ? { ok: true, value: {} } : reply;
      },
    });
    await show(network);
    await openMenu('Search index');
    await click(menuItem('Take out of shop'));
    await openMenu('Payment tests');
    await click(menuItem('Take out of shop'));
    expect(calls).toEqual([
      {
        params: { id: SPACES.shop },
        body: { machine: MACHINES.sams, session: 'search', in: false },
      },
      {
        params: { id: SPACES.shop },
        body: { machine: MACHINES.workstation, session: 'payment', in: false },
      },
    ]);
    await act(async () => network.set(shared(SPACES.shop, [PEOPLE.alex], { owner: PEOPLE.sam })));
    await openMenu('Search index');
    expect(() => menuItem('Take out of shop')).toThrow();
  });

  it('one’s own is taken out through its machine, someone else’s in the Cloud', async () => {
    const { calls, cloud } = moves();
    const network = createFakeNetwork({ cloud });
    const moveAgent = vi.fn(() => true);
    network.dialogs.moveAgent = moveAgent;
    await show(network);
    await openMenu('Cart page');
    await click(menuItem('Take out of shop'));
    expect(moveAgent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ machine: MACHINES.mac, session: 'cart' }),
      null,
    );
    expect(calls).toEqual([]);
    await openMenu('Search index');
    await click(menuItem('Take out of shop'));
    expect(moveAgent).toHaveBeenCalledOnce();
    expect(calls).toHaveLength(1);
  });

  it('an agent that couldn’t be taken out says so, and one in no space has nothing to leave', async () => {
    const network = createFakeNetwork({ cloud: () => ({ ok: false, error: 'timeout' }) });
    await show(network);
    await openMenu('Payment tests');
    await click(menuItem('Take out of shop'));
    expect(getToastsSnapshot().map((toast) => toast.message)).toEqual([
      'Couldn’t take Payment tests out of shop',
    ]);
    await act(async () => network.set({ ...demoDirectory, spaces: [] }));
    await openMenu('Payment tests');
    expect(() => menuItem('Take out of shop')).toThrow();
  });

  it('after Stop is confirmed the list has the keyboard again', async () => {
    await show();
    await act(async () => grid().focus());
    await key(grid(), 'ContextMenu');
    await click(menuItem('Stop'));
    await click(named('Stop', dialog() as HTMLElement));
    expect(document.activeElement).toBe(grid());
  });

  it('dropping an agent on its own space does nothing', async () => {
    await show(createFakeNetwork({ cloud: () => ({ ok: false, error: 'timeout' }) }));
    await drop('Cart page', 'shop');
    expect(getToastsSnapshot()).toEqual([]);
  });
});

describe('making and changing a space', () => {
  const made = { id: 'made', network: 'n', name: 'docs', owner: PEOPLE.alex, people: [] };
  const choose = async (title: string) => {
    const label = [...document.querySelectorAll<HTMLElement>('.new-space__agent')].find((el) =>
      el.textContent?.startsWith(title),
    );
    await click(label?.querySelector('input') as HTMLElement);
  };

  it('creates it with the chosen agents and opens it; only my own are offered', async () => {
    const calls: [string, unknown][] = [];
    const cloud: CloudReply = (route, { body }) => {
      calls.push([route, body]);
      return { ok: true, value: route === 'POST spaces' ? made : {} };
    };
    await show(createFakeNetwork({ cloud }));
    await fromMore('New space');
    expect(dialog()?.textContent).not.toContain('Search index');
    expect((named('Create') as HTMLButtonElement).disabled).toBe(true);
    await type(dialog()?.querySelector('input') as HTMLElement, ' docs ');
    await choose('Docs site');
    await click(named('Create'));
    expect(calls).toEqual([
      ['POST spaces', { name: 'docs', network: demoDirectory.networks[0].id }],
      ['PUT spaces/:id/sessions', { machine: MACHINES.mac, session: 'docs', in: true, people: [] }],
    ]);
    expect(go).toHaveBeenLastCalledWith({ view: 'dashboard', section: 'agents', space: 'made' });
    expect(dialog()).toBeNull();
  });

  it('trying again after an agent couldn’t move never makes a second space', async () => {
    const calls: string[] = [];
    let fails = true;
    const cloud: CloudReply = (route) => {
      calls.push(route);
      if (route === 'POST spaces') return { ok: true, value: made };
      return fails ? { ok: false, error: 'timeout' } : { ok: true, value: {} };
    };
    await show(createFakeNetwork({ cloud }));
    await fromMore('New space');
    await type(dialog()?.querySelector('input') as HTMLElement, 'docs');
    await choose('Docs site');
    await click(named('Create'));
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
      'Couldn’t move Docs site to docs',
    );
    fails = false;
    await click(named('Create'));
    expect(calls.filter((route) => route === 'POST spaces')).toHaveLength(1);
    expect(dialog()).toBeNull();
  });

  it('is offered on the Agents page and not in the navigation or on a space’s page', async () => {
    await show();
    const more = () => click(named('More', main().querySelector('header') as HTMLElement));
    await more();
    expect(menuItem('New space')).toBeDefined();
    expect(document.querySelectorAll('.dash__nav button')).toHaveLength(1);
    await act(async () => goTo(SHOP));
    await more();
    expect(() => menuItem('New space')).toThrow();
    await click(named('Back', main()));
    await more();
    expect(menuItem('New space')).toBeDefined();
  });

  it('is in the page’s menu on a phone', async () => {
    width = 390;
    await show();
    await click(named('More'));
    await click(menuItem('New space'));
    expect(dialog()?.textContent).toContain('New space');
  });

  it('a double press makes one space', async () => {
    const calls: string[] = [];
    const cloud: CloudReply = async (route) => {
      calls.push(route);
      return { ok: true, value: made };
    };
    await show(createFakeNetwork({ cloud }));
    await fromMore('New space');
    await type(dialog()?.querySelector('input') as HTMLElement, 'docs');
    const create = named('Create');
    await act(async () => {
      create.click();
      create.click();
    });
    expect(calls).toEqual(['POST spaces']);
  });

  const held = (route: string, value: unknown) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cloud: CloudReply = async (asked, request) => {
      if (asked !== route) return demoCloud(asked, request);
      await gate;
      return { ok: true, value };
    };
    return { cloud, release: () => act(async () => release()) };
  };

  it('a slow delete leaves someone who went elsewhere where they are', async () => {
    const { cloud, release } = held('DELETE spaces/:id', {});
    await show(createFakeNetwork({ cloud }), SHOP);
    await click(named('More'));
    await click(menuItem('Delete'));
    await click(named('Delete', dialog() as HTMLElement));
    await click(document.querySelector<HTMLElement>('.dash__item') as HTMLElement);
    go.mockClear();
    await release();
    expect(go).not.toHaveBeenCalled();
  });

  it('a cancelled new space neither opens nor closes the next one', async () => {
    const { cloud, release } = held('POST spaces', made);
    await show(createFakeNetwork({ cloud }));
    await fromMore('New space');
    await type(dialog()?.querySelector('input') as HTMLElement, 'docs');
    await click(named('Create'));
    await click(named('Cancel'));
    await fromMore('New space');
    go.mockClear();
    await release();
    expect(go).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain('New space');
  });

  it('a just made space waits for the directory, and is gone only once it was there', async () => {
    const cloud: CloudReply = (route, request) =>
      route === 'POST spaces' ? { ok: true, value: made } : demoCloud(route, request);
    const network = createFakeNetwork({ cloud });
    await show(network);
    await fromMore('New space');
    await type(dialog()?.querySelector('input') as HTMLElement, 'docs');
    await click(named('Create'));
    expect(main().querySelector('h1')?.textContent).toBe('docs');
    expect(main().textContent).not.toContain('This space is gone');
    expect(main().querySelector('[aria-busy="true"] .still-water__under')).not.toBeNull();
    await untilSaid('Loading agents');
    await act(async () =>
      network.set({ ...demoDirectory, spaces: [...demoDirectory.spaces, made] }),
    );
    expect(main().textContent).toContain('No agents in docs');
    await act(async () => network.set(demoDirectory));
    expect(main().textContent).toContain('This space is gone');
  });

  it('New space left open at sign-out isn’t open after the next sign-in', async () => {
    await show();
    await fromMore('New space');
    expect(dialog()).not.toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    await show();
    expect(dialog()).toBeNull();
  });

  it('renames and deletes my own space, and offers neither for someone else’s', async () => {
    const calls: [string, unknown][] = [];
    const cloud: CloudReply = (route, { body }) => {
      calls.push([route, body]);
      return { ok: true, value: made };
    };
    const network = createFakeNetwork({ cloud });
    await show(network);
    await groupBy('Space');
    await click(named('More for infra'));
    await click(menuItem('Rename'));
    await type(dialog()?.querySelector('input') as HTMLElement, 'ops');
    await click(named('Save'));
    await click(named('More for infra'));
    await click(menuItem('Delete'));
    expect(dialog()?.textContent).toContain('Its agents keep running');
    await click(named('Delete', dialog() as HTMLElement));
    expect(calls).toEqual([
      ['PATCH spaces/:id', { name: 'ops' }],
      ['DELETE spaces/:id', undefined],
    ]);
    const spaces = demoDirectory.spaces.map((space) => ({ ...space, owner: PEOPLE.sam }));
    await act(async () => network.set({ ...demoDirectory, spaces }));
    expect(() => named('More for infra')).toThrow();
  });
});

describe('what the app opens for this page', () => {
  it('a new agent, in the space it was asked for in', async () => {
    const network = createFakeNetwork();
    await show(network);
    await groupBy('Space');
    await click(named('New agent', main().querySelector('header') as HTMLElement));
    await click(named('New agent in infra'));
    await act(async () => goTo(SHOP));
    await click(named('New agent', main().querySelector('header') as HTMLElement));
    await click(named('New agent in shop'));
    expect(network.asked).toEqual([
      ['newAgent', {}],
      ['newAgent', { space: SPACES.infra }],
      ['newAgent', { space: SPACES.shop }],
      ['newAgent', { space: SPACES.shop }],
    ]);
  });

  it('Share, for a space or an agent of mine', async () => {
    const network = createFakeNetwork();
    await show(network);
    await groupBy('Space');
    await click(named('More for infra'));
    await click(menuItem('Share'));
    await openMenu('Payment tests');
    await click(menuItem('Share'));
    await act(async () => goTo(SHOP));
    await click(named('Share', main().querySelector('header') as HTMLElement));
    expect(network.asked).toEqual([
      ['share', { kind: 'space', id: SPACES.infra }],
      ['share', { kind: 'session', machine: MACHINES.workstation, session: 'payment' }],
      ['share', { kind: 'space', id: SPACES.shop }],
    ]);
  });

  it('nothing to share in someone else’s space', async () => {
    const spaces = demoDirectory.spaces.map((space) => ({ ...space, owner: PEOPLE.sam }));
    await show(createFakeNetwork({ directory: { ...demoDirectory, spaces } }), SHOP);
    expect(() => named('Share', main())).toThrow();
  });

  it('Retry, when the Cloud can’t be reached', async () => {
    const network = createFakeNetwork({ status: 'offline' });
    await show(network);
    await click(named('Retry'));
    expect(network.asked).toEqual([['retry']]);
  });

  it('a long press opens a row’s menu and not the row; a scroll opens neither', async () => {
    await show();
    vi.useFakeTimers();
    const touch = (kind: string, clientY = 0) =>
      act(async () => {
        const event = new MouseEvent(kind, { bubbles: true, clientY });
        row('Payment tests').dispatchEvent(Object.assign(event, { pointerType: 'touch' }));
      });
    await touch('pointerdown');
    await touch('pointermove', 30);
    await act(async () => vi.advanceTimersByTime(600));
    expect(document.querySelector('.ctxmenu__item')).toBeNull();
    await touch('pointerdown');
    await act(async () => vi.advanceTimersByTime(600));
    vi.useRealTimers();
    expect(menuItem('Rename')).toBeDefined();
    // Without this the browser follows the finger's lift with a mouse press, which closes the menu.
    const lift = new Event('touchend', { bubbles: true, cancelable: true });
    await act(async () => void row('Payment tests').dispatchEvent(lift));
    expect(lift.defaultPrevented).toBe(true);
    await click(row('Payment tests'));
    expect(go).not.toHaveBeenCalled();
  });

  it('a tap keeps its click', async () => {
    await show();
    const lift = new Event('touchend', { bubbles: true, cancelable: true });
    await act(async () => void row('Payment tests').dispatchEvent(lift));
    expect(lift.defaultPrevented).toBe(false);
  });

  it('a row’s menu, without a right click', async () => {
    await show();
    await click(named('More for Payment tests'));
    expect(menuItem('Rename')).toBeDefined();
    expect(go).not.toHaveBeenCalled();
  });
});

describe('an agent that isn’t stopped or renamed', () => {
  const answer = (over: object) =>
    act(async () => {
      const asked = h.posted.at(-1) as { requestId: number };
      const reply = { type: 'session:opResult', requestId: asked.requestId, ...over };
      for (const listener of [...h.listeners]) listener(reply as HostToWebview);
    });
  const stop = async () => {
    await openMenu('Payment tests');
    await click(menuItem('Stop'));
    await click(named('Stop', dialog() as HTMLElement));
  };
  const rename = async () => {
    await openMenu('Payment tests');
    await click(menuItem('Rename'));
    await type(named('Rename Payment tests'), 'Refund tests');
    await key(named('Rename Payment tests'), 'Enter');
  };
  const toasts = () => getToastsSnapshot().map((toast) => toast.message);

  it('says so when it is refused', async () => {
    await show();
    await stop();
    await answer({ ok: false, reason: 'server-unavailable' });
    expect(toasts()).toEqual(['Couldn’t stop Payment tests']);
    await rename();
    await answer({ ok: false, reason: 'invalid-name' });
    expect(toasts()).toContain('Couldn’t rename Payment tests');
  });

  it('says nothing when it is done', async () => {
    await show();
    await stop();
    await answer({ ok: true });
    await rename();
    await answer({ ok: true });
    expect(toasts()).toEqual([]);
  });

  it('looks at the directory when no answer comes', async () => {
    const network = createFakeNetwork();
    await show(network);
    vi.useFakeTimers();
    await stop();
    await rename();
    const sessions = demoDirectory.sessions.map((entry) =>
      entry.session === 'payment'
        ? { ...entry, state: 'ended' as const, title: 'Refund tests' }
        : entry,
    );
    await act(async () => network.set({ ...demoDirectory, sessions }));
    await act(async () => vi.advanceTimersByTimeAsync(15_001));
    expect(toasts()).toEqual([]);
  });

  it('says so when no answer comes and nothing has changed', async () => {
    await show();
    vi.useFakeTimers();
    await stop();
    await rename();
    await act(async () => vi.advanceTimersByTimeAsync(15_001));
    expect(toasts()).toEqual(['Couldn’t stop Payment tests', 'Couldn’t rename Payment tests']);
  });
});

describe('setting up Conduit in the program of an agent', () => {
  const SET_UP = 'Set up Conduit MCP…';
  const status = (
    cli: string,
    state: string,
    { found = true, broken = false }: { found?: boolean; broken?: boolean } = {},
  ) => ({
    clis: [{ cli, found, user: { state, path: '' }, project: null, items: {} }],
    attention: broken ? [{ cli, item: 'hook', state: 'outdated' }] : [],
  });
  const labels = () =>
    [...document.querySelectorAll('.ctxmenu__item')].map((el) =>
      el.textContent?.replace('▸', '').trim(),
    );
  beforeEach(() => {
    h.setUp.mockReset();
    h.setUp.mockResolvedValue(null);
  });

  it('is offered last, below what was there, and opens Settings for that machine', async () => {
    let answer = (_: unknown) => {};
    h.setUp.mockReturnValue(new Promise((done) => (answer = done)));
    await show();
    await openMenu('Payment tests');
    expect(h.setUp).toHaveBeenCalledExactlyOnceWith(MACHINES.workstation);
    const before = labels();
    expect(before).not.toContain(SET_UP);
    await act(async () => answer(status('codex', 'not-installed')));
    expect(labels()).toEqual([...before, SET_UP]);
    await click(menuItem(SET_UP));
    expect(go).toHaveBeenLastCalledWith({
      view: 'settings',
      section: 'agents',
      machine: MACHINES.workstation,
    });
  });

  it('asks this computer itself', async () => {
    h.setUp.mockImplementation(async (machine) =>
      machine === null ? status('claude', 'installed', { broken: true }) : null,
    );
    await show(createFakeNetwork({ thisMachine: MACHINES.laptop }));
    await openMenu('Checkout refactor');
    expect(labels()).toContain(SET_UP);
  });

  it.each([
    ['it is set up', status('codex', 'installed')],
    ['only another program needs it', status('claude', 'not-installed')],
    ['the program is not on the machine', status('codex', 'not-installed', { found: false })],
    ['the machine doesn’t answer', null],
  ])('is not offered when %s', async (_, answer) => {
    h.setUp.mockResolvedValue(answer);
    await show();
    await openMenu('Payment tests');
    expect(h.setUp).toHaveBeenCalled();
    expect(labels()).not.toContain(SET_UP);
  });

  it('is never asked about someone else’s agent, or one whose machine is offline', async () => {
    const network = createFakeNetwork();
    await show(network);
    await openMenu('Search index');
    await act(async () => network.set(withOffline(demoDirectory, MACHINES.workstation)));
    await openMenu('Payment tests');
    expect(h.setUp).not.toHaveBeenCalled();
  });

  it('an answer for a menu that is gone changes nothing', async () => {
    let answer = (_: unknown) => {};
    h.setUp.mockReturnValueOnce(new Promise((done) => (answer = done)));
    await show();
    await openMenu('Payment tests');
    await openMenu('Search index');
    await act(async () => answer(status('codex', 'not-installed')));
    expect(labels()).not.toContain(SET_UP);
  });
});
