// @vitest-environment jsdom
import { act, type ReactNode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardSection } from '../dashboard/sections';
import { watchSurfaces } from '../motion/surfaces';
import { onDemandView } from '../on-demand-view';
import { DashboardFrame } from './dashboard-frame';
import type { DashboardPlace } from './navigation';
import {
  type Navigation,
  NavigationContext,
  NetworkStoreContext,
  type Place,
  type Section,
  type SectionHeader,
} from './seams';
import { createSignedOutNetwork } from './signed-out-network';

let width = 1440;
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = (query: string) => {
    const [, bound, px] = /\((min|max)-width: ([\d.]+)px\)/.exec(query) ?? [];
    const matches = bound === 'min' ? width >= Number(px) : width <= Number(px);
    return {
      matches,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as MediaQueryList;
  };
});

const AGENTS: DashboardPlace = { view: 'dashboard', section: 'agents' };
const SHOP: DashboardPlace = { ...AGENTS, section: 'agents', space: 'shop' };
const MACHINES: DashboardPlace = { view: 'dashboard', section: 'machines' };
const LAPTOP: DashboardPlace = { view: 'dashboard', section: 'machines', machine: 'm1' };
const CHANGES: DashboardPlace = { view: 'dashboard', section: 'library', page: 'changes' };

const clear = vi.fn();
const change = vi.fn();
let extra: Partial<SectionHeader>;

const agents: Section = {
  id: 'agents',
  icon: <i />,
  label: 'Agents',
  useNav: () => ({ count: 7 }),
  useView(place) {
    const [text, setText] = useState('');
    const space = place.view === 'dashboard' && place.section === 'agents' && place.space;
    return {
      header: { title: space || 'Agents', search: { text, change: setText }, ...extra },
      content: <p>agents matching {text || 'anything'}</p>,
    };
  },
};
const plain = (id: 'machines' | 'people' | 'library', label: string): Section => ({
  id,
  icon: <i />,
  label,
  useNav: () => ({}),
  useView: (place) => ({
    header: {
      title:
        place.view === 'dashboard' && place.section === 'machines' && place.machine
          ? 'Laptop'
          : label,
    },
    content: <p>{label} content</p>,
  }),
});
const LIBRARY: DashboardPlace = { view: 'dashboard', section: 'library' };
const library: Section = {
  ...plain('library', 'Library'),
  useNav: () => ({ badge: <b>2</b> }),
  useView(place) {
    const changes = place.view === 'dashboard' && 'page' in place && place.page === 'changes';
    const [text, setText] = useState('');
    return {
      header: {
        title: 'Library',
        tabs: {
          selected: changes ? 'changes' : 'files',
          items: [
            { id: 'files', label: 'Files', place: LIBRARY },
            { id: 'changes', label: 'Changes', count: 2, place: CHANGES },
          ],
        },
        search: { text, change: setText },
      },
      content: <p>Library content</p>,
    };
  },
};
const sections = [agents, plain('machines', 'Machines'), plain('people', 'People'), library];

let root: Root;
let host: HTMLElement;
const go = vi.fn();
const back = vi.fn();
beforeEach(() => {
  width = 1440;
  extra = {};
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function show(
  place: DashboardPlace,
  shown = true,
  entries: readonly DashboardSection[] = sections,
) {
  const navigation: Navigation = { place, go, back, forward: () => {} };
  await act(async () =>
    root.render(
      <NetworkStoreContext value={createSignedOutNetwork()}>
        <NavigationContext value={navigation}>
          <DashboardFrame
            place={place}
            shown={shown}
            sections={entries}
            tools={{ needsYou: <b>bell</b>, you: <b>picture</b> }}
          />
        </NavigationContext>
      </NetworkStoreContext>,
    ),
  );
}
const visible = (el: Element) => !el.closest('[hidden]');
const named = (name: string, scope: ParentNode = document) => {
  const found = [...scope.querySelectorAll<HTMLElement>('button, input')].find(
    (el) =>
      visible(el) &&
      (el.getAttribute('aria-label') ?? el.textContent?.replace(/\d+$/, '')) === name,
  );
  if (!found) throw new Error(`no control named ${name}`);
  return found;
};
const nav = () => {
  const found = host.querySelector('nav');
  if (!found) throw new Error('no navigation');
  return found;
};
const labels = () =>
  [...nav().querySelectorAll('button')].map((b) => b.textContent?.replace(/\d+$/, ''));
const click = (el: HTMLElement) => act(async () => el.click());
const press = (key: string) =>
  act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
  });
const type = (input: HTMLElement, text: string) =>
  act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    set?.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const heading = () => [...host.querySelectorAll('h1')].find(visible)?.textContent;
const tabs = () =>
  [...host.querySelectorAll('[role="tab"]')].filter(visible).map((tab) => tab.ariaLabel);
const scroller = () =>
  [...host.querySelectorAll<HTMLElement>('.dash__content')].find(visible) as HTMLElement;

it('gives up a whole page as it was when the next one is split into panels', async () => {
  const left: (string | null)[] = [];
  const added: (string | undefined)[] = [];
  const stop = watchSurfaces({
    added: ({ spec }) => added.push(spec.shows),
    removed: ({ element }) => left.push(element.textContent),
    changed: () => {},
  });
  const one: Section = {
    ...agents,
    useView(place) {
      const split = 'space' in place && place.space !== undefined;
      const title = split ? 'shop' : 'Agents';
      return { header: { title }, split, content: <p>{title} rows</p> };
    },
  };
  await show(AGENTS, true, [one]);
  left.length = 0;
  await show(SHOP, true, [one]);
  stop();
  expect(left).toHaveLength(1);
  expect(left[0]).toContain('Agents rows');
  expect(added.at(-1)).toBe('shop');
});

describe('navigation', () => {
  it('lists only the sections, on every page', async () => {
    await show(AGENTS);
    expect(labels()).toEqual(['Agents', 'Machines', 'People', 'Library']);
    await show(CHANGES);
    expect(labels()).toEqual(['Agents', 'Machines', 'People', 'Library']);
  });

  it('marks its section as current on every page of it', async () => {
    const current = () =>
      [...nav().querySelectorAll('[aria-current]')].map((b) => b.textContent?.replace(/\d+$/, ''));
    await show(CHANGES);
    expect(current()).toEqual(['Library']);
    await show(SHOP);
    expect(current()).toEqual(['Agents']);
    await show(LAPTOP);
    expect(current()).toEqual(['Machines']);
  });

  it('goes to a section', async () => {
    await show(AGENTS);
    await click(named('Machines', nav()));
    expect(go).toHaveBeenCalledWith(MACHINES);
  });

  it('keeps the navigation button focused when a section finishes loading', async () => {
    const { useView, ...machineNav } = plain('machines', 'Machines');
    const arrive = Promise.withResolvers<void>();
    const View = onDemandView(async () => {
      await arrive.promise;
      return function Machines({
        place,
        render,
      }: {
        place: Place;
        render(view: ReturnType<Section['useView']>): ReactNode;
      }) {
        return render(useView(place));
      };
    });
    const entries = [agents, { ...machineNav, View }];
    await show(AGENTS, true, entries);
    const button = named('Machines', nav());
    button.focus();
    await show(MACHINES, true, entries);
    expect(heading()).toBeUndefined();
    expect(document.activeElement).toBe(button);
    await act(async () => arrive.resolve());
    expect(heading()).toBe('Machines');
    expect(document.activeElement).toBe(button);
  });

  it('is one tab stop, and arrows move through it', async () => {
    await show(CHANGES);
    const stops = [...nav().querySelectorAll('button')].filter((b) => b.tabIndex === 0);
    expect(stops.map((b) => b.textContent)).toEqual(['Library2']);
    named('Library', nav()).focus();
    await press('ArrowUp');
    expect(document.activeElement).toBe(named('People', nav()));
    await press('Home');
    expect(document.activeElement).toBe(named('Agents', nav()));
    await press('End');
    expect(document.activeElement).toBe(named('Library', nav()));
    await press('ArrowDown');
    expect(document.activeElement).toBe(named('Agents', nav()));
    await press('ArrowUp');
    expect(document.activeElement).toBe(named('Library', nav()));
  });
});

describe('tabs', () => {
  it('stand after the title, say which page is shown, and go to another', async () => {
    await show(CHANGES);
    const lead = named('Changes (2)').closest('.dash__lead');
    expect(lead?.querySelector('h1')?.textContent).toBe('Library');
    expect(tabs()).toEqual(['Files', 'Changes (2)']);
    expect(named('Changes (2)').getAttribute('aria-selected')).toBe('true');
    await click(named('Files'));
    expect(go).toHaveBeenCalledWith(LIBRARY);
  });

  it('search is asked for the page on screen, and each keeps its scroll', async () => {
    await show(CHANGES);
    await click(named('Search'));
    expect(named('Search Changes')).toBeDefined();
    await act(async () => {
      scroller().scrollTop = 80;
      scroller().dispatchEvent(new Event('scroll'));
    });
    await show(LIBRARY);
    expect(scroller().scrollTop).toBe(0);
    await show(CHANGES);
    expect(scroller().scrollTop).toBe(80);
  });
});

describe('coming back', () => {
  it('back returns to the same section, scroll and filter', async () => {
    await show(AGENTS);
    await click(named('Search'));
    await type(named('Search Agents'), 'pay');
    await act(async () => {
      scroller().scrollTop = 120;
      scroller().dispatchEvent(new Event('scroll'));
    });
    await show(MACHINES);
    expect(heading()).toBe('Machines');
    await show(AGENTS);
    expect(scroller().textContent).toBe('agents matching pay');
    expect(scroller().scrollTop).toBe(120);
  });

  it('from a page of another build the list has its scroll, search, filter and sort', async () => {
    const one: Section = {
      ...agents,
      useView(place) {
        const [text, setText] = useState('');
        const [sort, setSort] = useState('name');
        const [picked, setPicked] = useState<Readonly<Record<string, readonly string[]>>>({});
        const split = 'space' in place && place.space !== undefined;
        return {
          header: {
            title: split ? 'shop' : 'Agents',
            ...(!split && { search: { text, change: setText } }),
          },
          split,
          content: split ? (
            <p>shop</p>
          ) : (
            <button
              type="button"
              onClick={() => {
                setSort('recent');
                setPicked({ state: ['idle'] });
              }}
            >
              {[text, sort, ...(picked.state ?? [])].join(' ')}
            </button>
          ),
        };
      },
    };
    await show(AGENTS, true, [one]);
    await click(named('Search'));
    await type(named('Search Agents'), 'pay');
    await click(named('pay name'));
    await act(async () => {
      scroller().scrollTop = 120;
      scroller().dispatchEvent(new Event('scroll'));
    });
    await show(SHOP, true, [one]);
    expect(scroller().textContent).toBe('shop');
    expect(scroller().scrollTop).toBe(0);
    await show(AGENTS, true, [one]);
    expect(scroller().textContent).toBe('pay recent idle');
    expect(scroller().scrollTop).toBe(120);
    expect(named('Search Agents')).toHaveProperty('value', 'pay');
  });

  it('keeps a scroll position for each place, and starts a new one at the top', async () => {
    await show(AGENTS);
    await act(async () => {
      scroller().scrollTop = 120;
      scroller().dispatchEvent(new Event('scroll'));
    });
    await show(SHOP);
    expect(scroller().scrollTop).toBe(0);
    await show(AGENTS);
    expect(scroller().scrollTop).toBe(120);
  });

  it('keeps everything while Editor is shown', async () => {
    await show(AGENTS);
    await click(named('Search'));
    await type(named('Search Agents'), 'pay');
    await show(AGENTS, false);
    expect(host.querySelector('.dash')?.hasAttribute('hidden')).toBe(true);
    await show(AGENTS);
    expect(scroller().textContent).toBe('agents matching pay');
  });
});

describe('header', () => {
  it('shows only what the section has', async () => {
    await show(MACHINES);
    const header = [...host.querySelectorAll('header')].find(visible);
    expect(header?.querySelectorAll('button')).toHaveLength(0);
  });

  it('Escape clears the search, then closes it onto its icon', async () => {
    await show(AGENTS);
    await click(named('Search'));
    const input = named('Search Agents');
    expect(document.activeElement).toBe(input);
    await type(input, 'pay');
    await press('Escape');
    expect(scroller().textContent).toBe('agents matching anything');
    await press('Escape');
    expect(document.activeElement).toBe(named('Search'));
  });

  it('filters by several values, says when it is on, and clears', async () => {
    const group = {
      id: 'machine',
      label: 'Machine',
      options: [
        { value: 'l', label: 'Laptop' },
        { value: 'w', label: 'Workstation' },
      ],
    };
    extra = { filter: { groups: [{ ...group, picked: [] }], change, clear } };
    await show(AGENTS);
    expect(named('Filter').dataset.on).toBeUndefined();
    extra = { filter: { groups: [{ ...group, picked: ['l'] }], change, clear } };
    await show({ ...AGENTS });
    expect(named('Filter, on').dataset.on).toBe('true');
    await click(named('Filter, on'));
    await click(named('Workstation'));
    expect(change).toHaveBeenLastCalledWith('machine', ['l', 'w']);
    await click(named('Laptop'));
    expect(change).toHaveBeenLastCalledWith('machine', []);
    await click(named('Clear'));
    expect(clear).toHaveBeenCalledOnce();
  });

  it('sorts and groups from one icon', async () => {
    const pick = vi.fn();
    extra = {
      sort: {
        value: 'recent',
        options: [
          { value: 'recent', label: 'Recent' },
          { value: 'name', label: 'Name' },
        ],
        pick,
      },
    };
    await show(AGENTS);
    await click(named('View'));
    const items = [...document.querySelectorAll('[role="menuitemradio"]')];
    expect(items.map((i) => i.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    await click(items[1] as HTMLElement);
    expect(pick).toHaveBeenCalledWith('name');
  });

  it('the add button runs, or opens its menu', async () => {
    const run = vi.fn();
    extra = { add: { label: 'New agent', run } };
    await show(AGENTS);
    await click(named('New agent'));
    expect(run).toHaveBeenCalledOnce();
    extra = { add: { label: 'Add', menu: [{ label: 'New file', onClick: run }] } };
    await show({ ...AGENTS });
    await click(named('Add'));
    await click(named('New file'));
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('narrow windows', () => {
  it('below 1024 px the navigation opens over the section and a pick closes it', async () => {
    width = 1023;
    await show(AGENTS);
    const open = () => !nav().closest('[hidden]');
    expect(open()).toBe(false);
    await click(named('Sections'));
    expect(open()).toBe(true);
    expect(document.activeElement).toBe(named('Agents', nav()));
    await click(named('Machines', nav()));
    expect(go).toHaveBeenCalledWith(MACHINES);
    expect(open()).toBe(false);
    await click(named('Sections'));
    await press('Escape');
    expect(open()).toBe(false);
    expect(document.activeElement).toBe(named('Sections'));
  });

  it('on a phone the sections are tabs at the bottom and a section’s tabs are along the top', async () => {
    width = 390;
    await show(CHANGES);
    expect(heading()).toBe('Library');
    expect(labels()).toEqual(['Agents', 'Machines', 'People', 'Library']);
    expect(host.textContent).toMatch(/bell.*picture/);
    expect(tabs()).toEqual(['Files', 'Changes (2)']);
    await click(named('Files'));
    expect(go).toHaveBeenCalledWith(LIBRARY);
  });

  it('draws the bell and the picture once, in the section on screen', async () => {
    width = 390;
    const drawn = () => host.textContent?.match(/bell|picture/g) ?? [];
    await show(AGENTS);
    await show(CHANGES);
    expect(drawn()).toEqual(['bell', 'picture']);
    await show(CHANGES, false);
    expect(drawn()).toEqual([]);
  });

  it('on a phone a page its section does not list has a way back', async () => {
    width = 390;
    await show(LAPTOP);
    expect(heading()).toBe('Laptop');
    await click(named('Back'));
    expect(back).toHaveBeenCalledOnce();
  });
});
