// @vitest-environment jsdom
import '../../components/loading-dom.testing';
import type { Directory } from '@conduit/protocol/network/directory';
import type {
  LinksReplaced,
  LinksReplacedCalls,
} from '@conduit/workspace/contracts/links-replaced';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { untilSaid } from '../../loading/said.testing';

const h = vi.hoisted(() => ({
  machine: null as null | ((id: string | null) => unknown),
  links: null as null | LinksReplacedCalls,
  asked: [] as string[],
}));
vi.mock('../../bridge', () => ({
  post: () => {},
  personAsks: (machine: string) => h.asked.push(machine),
  subscribe: () => () => {},
  callsOn: (id: string | null) => ({ machine: h.machine?.(id), linksReplaced: h.links }),
  get isDesktop() {
    return h.links !== null;
  },
}));

import { loadEverything } from '../../on-demand';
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
  withOffline,
} from '../network.fake';
import { createFakeMachineCalls } from './machine-calls.fake';
import { cloudWithFacts, facts, load } from './machine-facts.fake';
import { machinesSection } from './section';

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
    return {
      // Still, or the living marks draw every frame of the minutes the fake clock runs through.
      matches: query.includes('reduced-motion')
        ? true
        : bound === 'min'
          ? width >= Number(px)
          : width <= Number(px),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as MediaQueryList;
  };
});

const LIST: DashboardPlace = { view: 'dashboard', section: 'machines' };
const at = (machine: string): DashboardPlace => ({ ...LIST, machine });
const go = vi.fn();
let root: Root;
let calls: ReturnType<typeof createFakeMachineCalls>;
type Network = ReturnType<typeof createFakeNetwork>;

function Frame({ network, first }: { network: Network; first: DashboardPlace }) {
  const [place, setPlace] = useState(first);
  const navigation: Navigation = {
    place,
    go(to) {
      go(to);
      if (to.view === 'dashboard' && to.section === 'machines') setPlace(to);
    },
    back() {},
    forward() {},
  };
  return (
    <NetworkStoreContext value={network.store}>
      <NavigationContext value={navigation}>
        <DialogsContext value={network.dialogs}>
          <DashboardFrame
            place={place}
            shown
            tools={{ needsYou: null, you: null }}
            sections={[machinesSection]}
          />
        </DialogsContext>
      </NavigationContext>
    </NetworkStoreContext>
  );
}
const show = async (first: DashboardPlace = LIST, network = createFakeNetwork()) => {
  await act(async () => root.render(<Frame network={network} first={first} />));
  return network;
};

beforeEach(() => {
  width = 1440;
  go.mockClear();
  __resetToastsForTest();
  calls = createFakeMachineCalls();
  h.machine = calls.on;
  h.links = null;
  root = createRoot(document.body.appendChild(document.createElement('div')));
  localStorage.clear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const main = () => document.querySelector('main') as HTMLElement;
const rows = () => [...document.querySelectorAll<HTMLElement>('.machine-row')];
const names = () => rows().map((el) => el.querySelector('.machine-row__title')?.textContent);
const row = (name: string) => {
  const found = rows().find((el) => el.dataset.name === name);
  if (!found) throw new Error(`no row ${name}`);
  return found;
};
const cell = (name: string, column: string) =>
  row(name).querySelector<HTMLElement>(`[data-column="${column}"]`);
const menu = () => document.querySelector('[role="menu"]') as HTMLElement;
const items = () =>
  [...menu().querySelectorAll<HTMLElement>('[role^="menuitem"]')].map((el) => el.textContent);
const openRowMenu = (name: string) => click(named(`More for ${name}`, row(name)));
/** What the row's menu holds, and shut again. */
const offered = async (name: string) => {
  await openRowMenu(name);
  const found = items();
  await openRowMenu(name);
  return found;
};
const choose = async (name: string, item: string) => {
  await openRowMenu(name);
  await click(named(item, menu()));
};
const updating = (name: string) => row(name).querySelector('[aria-label="Updating"]') !== null;
const press = (el: Element, key: string, over: KeyboardEventInit = {}) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...over }));
  });
const controls = (within: ParentNode) =>
  [...within.querySelectorAll<HTMLElement>('button, [role="menuitem"], [role="switch"]')].map(
    (el) => el.getAttribute('aria-label') ?? el.textContent,
  );
const named = (name: string, within: ParentNode = document) => {
  const found = [
    ...within.querySelectorAll<HTMLElement>('button, input, [role^="menuitem"], [role="switch"]'),
  ].find((el) => (el.getAttribute('aria-label') ?? el.textContent) === name);
  if (!found) throw new Error(`nothing named ${name} among ${controls(within).join(', ')}`);
  return found;
};
const click = (el: HTMLElement) => act(async () => el.click());
const type = (el: HTMLElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const toasts = () => getToastsSnapshot().map((toast) => toast.message);
const text = (el: Element | null) => el?.textContent ?? '';
const answering =
  (replies: Record<string, unknown>, seen: [string, unknown][] = []): CloudReply =>
  (route, request) => {
    seen.push([route, request]);
    return route in replies ? { ok: true, value: replies[route] } : demoCloud(route, request);
  };
const changeMachine = (id: string, over: object): Directory => ({
  ...demoDirectory,
  machines: demoDirectory.machines.map((entry) =>
    entry.id === id ? ({ ...entry, ...over } as typeof entry) : entry,
  ),
});

const asking = () => document.querySelector('[role="alertdialog"]') as HTMLElement;
const dialog = () => document.querySelector('[role="dialog"]');
const without = (id: string): Directory => ({
  ...demoDirectory,
  machines: demoDirectory.machines.filter((entry) => entry.id !== id),
});
const gate = () => {
  let open = () => {};
  const until = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { until, open: () => act(async () => open()) };
};

describe('the list', () => {
  /** Laptop busiest, Mac idlest; Workstation has said nothing. */
  const measured = () => [
    facts(MACHINES.laptop, { load: load(62, 30, 32), days: 300 }),
    facts(MACHINES.mac, { load: load(6, 9, 24), days: 45 }),
    facts(MACHINES.sams, { load: load(40, 11, 16), days: null }),
    facts(MACHINES.workstation, { days: 510 }),
  ];
  const withNumbers = (known = measured(), over: { directory?: Directory } = {}) =>
    show(LIST, createFakeNetwork({ cloud: cloudWithFacts(known), ...over }));

  it('a row each, least busy first, unknown and locked last; the navigation counts them', async () => {
    await withNumbers();
    expect(names()).toEqual(['Mac', 'Sam’s laptop', 'Laptop', 'Workstation', 'Sam’s server']);
    expect(text(document.querySelector('.dash__item'))).toBe('Machines5');
    expect(text(cell('Mac', 'processor'))).toBe('6%');
    expect(text(cell('Mac', 'memory'))).toBe('9 / 24 GB');
    expect(text(cell('Mac', 'added'))).toBe('45d');
    expect(text(cell('Laptop', 'added'))).toBe('10mo');
    expect(text(cell('Workstation', 'added'))).toBe('1.4y');
    expect(text(cell('Sam’s laptop', 'added'))).toBe('');
    expect(text(cell('Workstation', 'processor'))).toBe('');
    expect(text(cell('Workstation', 'agents'))).toBe('2');
    expect(cell('Laptop', 'memory')?.querySelector('.load-bar--full')).not.toBeNull();
    expect(row('Laptop').closest('[role="grid"]')).not.toBeNull();
    expect([...document.querySelectorAll('[role="columnheader"]')].map(text)).toEqual([
      'Machine',
      'Programs',
      'Processor',
      'Memory',
      'Agents',
      'Person',
      'Added',
    ]);
  });

  it('shows the programs a machine has, and which are not signed in', async () => {
    await show();
    expect(
      [...row('Workstation').querySelectorAll('.machine-row__program')].map((el) =>
        el.getAttribute('aria-label'),
      ),
    ).toEqual(['Claude Code', 'Codex, not signed in']);
  });

  it('offline comes after online in either direction, and says so', async () => {
    const directory = withOffline(demoDirectory, MACHINES.mac);
    await withNumbers(measured(), { directory });
    const ordered = ['Sam’s laptop', 'Laptop', 'Workstation', 'Mac', 'Sam’s server'];
    expect(names()).toEqual(ordered);
    expect(text(cell('Mac', 'processor'))).toBe('Offline');
    expect(text(cell('Mac', 'memory'))).toBe('');
    await click(named('Processor', main()));
    expect(names()).toEqual(['Laptop', 'Sam’s laptop', 'Workstation', 'Mac', 'Sam’s server']);
  });

  it('keeps its order while the numbers change, and takes it again on a sort', async () => {
    vi.useFakeTimers();
    let known = measured();
    const cloud: CloudReply = (route, request) => cloudWithFacts(known)(route, request);
    await show(LIST, createFakeNetwork({ cloud }));
    const before = names();
    known = known.map((one) =>
      one.id === MACHINES.mac ? { ...one, load: load(99, 23, 24) } : one,
    );
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(text(cell('Mac', 'processor'))).toBe('99%');
    expect(names()).toEqual(before);
    await click(named('Processor', main()));
    await click(named('Processor', main()));
    expect(names()).toEqual(['Sam’s laptop', 'Laptop', 'Mac', 'Workstation', 'Sam’s server']);
  });

  it('a Cloud that knows nothing of facts leaves those cells empty', async () => {
    await show();
    expect(names()).toEqual(['Laptop', 'Mac', 'Sam’s laptop', 'Workstation', 'Sam’s server']);
    for (const column of ['processor', 'memory', 'added'])
      expect(text(cell('Mac', column))).toBe('');
  });

  it('remembers the sort on this device', async () => {
    await show();
    await click(named('Machine', main()));
    await click(named('Machine', main()));
    expect(JSON.parse(localStorage.getItem('conduit.machines.view') ?? '{}').all.sort).toEqual({
      column: 'name',
      reversed: true,
    });
    expect(names()[0]).toBe('Workstation');
  });

  it('groups by person', async () => {
    await show();
    await click(named('Sort and group'));
    const group = [...menu().querySelectorAll('.viewmenu__section')][1] as HTMLElement;
    expect(group.querySelector('.viewmenu__label')?.textContent).toBe('Group');
    await click(named('Person', group));
    expect([...document.querySelectorAll('.dtable__group h2')].map(text)).toEqual(['Sam', 'You']);
    expect(cell('Mac', 'person')).toBeNull();
  });

  it('filters by program', async () => {
    const [laptop, ...others] = demoDirectory.machines;
    const agents = [{ cli: 'opencode', state: 'ready', firstMessage: true, version: null }];
    const directory = {
      ...demoDirectory,
      machines: [{ ...laptop, agents } as typeof laptop, ...others],
    };
    await show(LIST, createFakeNetwork({ directory }));
    await click(named('Filter'));
    await click(named('OpenCode'));
    expect(names()).toEqual(['Laptop']);
  });

  it('a column can be taken away', async () => {
    await show();
    await click(named('More', main()));
    await click(named('Memory', menu()));
    expect(cell('Mac', 'memory')).toBeNull();
  });

  it('a locked machine shows its name and owner and nothing else', async () => {
    await withNumbers();
    const locked = row('Sam’s server');
    expect(controls(locked)).toEqual(['Ask for access']);
    expect(text(locked)).toBe('Sam’s serverSAsk');
    expect(locked.querySelector('.person-mark')?.getAttribute('aria-label')).toBe('Sam');
    expect(locked.querySelector('.lucide-lock')).not.toBeNull();
    expect(calls.asked.some(([machine]) => machine === MACHINES.build)).toBe(false);
  });

  it('opens a machine by a click on its row, or Enter', async () => {
    await show();
    await click(row('Workstation'));
    expect(go).toHaveBeenLastCalledWith(at(MACHINES.workstation));
    await click(document.querySelector('.dash__item') as HTMLElement);
    const grid = main().querySelector<HTMLElement>('[role="grid"]') as HTMLElement;
    await act(async () => grid.focus());
    await press(grid, 'ArrowDown');
    await press(grid, 'Enter');
    expect(go).toHaveBeenLastCalledWith(at(MACHINES.mac));
  });

  it('my machine’s menu has everything, and New agent here is for it', async () => {
    const network = await show();
    expect(await offered('Workstation')).toEqual([
      'New agent here',
      'Rename',
      'Change icon',
      'Share',
      'Settings',
      'Remove',
    ]);
    await choose('Workstation', 'New agent here');
    await choose('Workstation', 'Share');
    expect(network.asked).toEqual([
      ['newAgent', { machine: MACHINES.workstation }],
      ['share', { kind: 'machine', id: MACHINES.workstation }],
    ]);
  });

  it('the keyboard opens the menu, on this computer without its id', async () => {
    const network = createFakeNetwork({ thisMachine: MACHINES.laptop });
    await show(LIST, network);
    const grid = main().querySelector<HTMLElement>('[role="grid"]') as HTMLElement;
    await act(async () => grid.focus());
    await press(grid, 'F10', { shiftKey: true });
    await click(named('New agent here', menu()));
    expect(network.asked).toEqual([['newAgent', {}]]);
  });

  it('an offline machine can’t be renamed, set up or started on, and says why', async () => {
    await show(LIST, createFakeNetwork({ directory: withOffline(demoDirectory, MACHINES.mac) }));
    await openRowMenu('Mac');
    for (const name of ['New agent here', 'Rename', 'Settings'])
      expect((named(name, menu()) as HTMLButtonElement).disabled).toBe(true);
    expect((named('Remove', menu()) as HTMLButtonElement).disabled).toBe(false);
    const pen = named('Rename Mac', row('Mac'));
    expect(pen.title).toBe('Mac is offline');
    await click(pen);
    expect(row('Mac').querySelector('input')).toBeNull();
  });

  it('someone else’s machine offers only New agent here, and only with control and start', async () => {
    await show();
    expect(controls(row('Sam’s laptop'))).toEqual([]);
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement('div')));
    const directory = changeMachine(MACHINES.sams, { access: 'control-start' });
    await show(LIST, createFakeNetwork({ directory }));
    expect(controls(row('Sam’s laptop'))).toEqual(['More for Sam’s laptop']);
    expect(await offered('Sam’s laptop')).toEqual(['New agent here']);
  });

  it('renames in place: Enter saves, Escape leaves, leaving the field saves', async () => {
    await show();
    const field = () => row('Mac').querySelector('input') as HTMLInputElement;
    await click(named('Rename Mac', row('Mac')));
    await press(field(), 'Escape');
    expect(calls.asked.some(([, what]) => what === 'change')).toBe(false);
    await choose('Mac', 'Rename');
    await type(field(), 'Studio');
    await press(field(), 'Enter');
    expect(calls.asked).toContainEqual([MACHINES.mac, 'change', { set: 'name', to: 'Studio' }]);
    expect(go).not.toHaveBeenCalled();
    expect(names()).toContain('Studio');
  });

  it('leaving the field saves, and a name the machine didn’t take comes back', async () => {
    await show();
    calls.refuse.add('change');
    await click(named('Rename Mac', row('Mac')));
    const field = row('Mac').querySelector('input') as HTMLInputElement;
    await type(field, 'Studio');
    await act(async () => field.blur());
    expect(toasts()).toEqual(['Couldn’t rename Mac']);
    expect(names()).toContain('Mac');
  });

  it('the owner picks one of ten icons, also while the machine is off', async () => {
    const seen: [string, unknown][] = [];
    const known = cloudWithFacts(measured());
    const cloud: CloudReply = (route, request) => {
      seen.push([route, request]);
      return known(route, request);
    };
    const directory = withOffline(demoDirectory, MACHINES.mac);
    await show(LIST, createFakeNetwork({ cloud, directory }));
    expect(row('Sam’s laptop').querySelector('[data-icon-of]')).toBeNull();
    await click(named('Change the icon of Mac', row('Mac')));
    expect(menu().querySelectorAll('[role="menuitemradio"]')).toHaveLength(10);
    expect(document.activeElement).toBe(named('Monitor', menu()));
    await press(document.activeElement as Element, 'ArrowRight');
    await press(document.activeElement as Element, 'ArrowDown');
    expect(document.activeElement).toBe(named('Lab', menu()));
    await click(document.activeElement as HTMLElement);
    expect(seen).toContainEqual([
      'PUT machines/:id/icon',
      { params: { id: MACHINES.mac }, body: { icon: 'lab' } },
    ]);
    expect(menu()).toBeNull();
    await choose('Mac', 'Change icon');
    expect(named('Lab', menu()).getAttribute('aria-checked')).toBe('true');
    expect(go).not.toHaveBeenCalled();
  });

  it('an icon the Cloud didn’t take says so', async () => {
    await show();
    await click(named('Change the icon of Mac', row('Mac')));
    await click(named('Star', menu()));
    expect(toasts()).toEqual(['Couldn’t save this']);
  });

  it('Remove asks first', async () => {
    await show();
    await choose('Mac', 'Remove');
    expect(text(asking())).toContain('Remove Mac?');
    expect(document.activeElement).toBe(named('Cancel', asking()));
  });

  it('Settings opens the machine’s settings', async () => {
    await show();
    await choose('Mac', 'Settings');
    expect(text(dialog())).toContain('Mac settings');
  });

  it('Update shows only where there is one, and asks only my own machines that are on', async () => {
    const directory = withOffline(demoDirectory, MACHINES.laptop);
    await show(LIST, createFakeNetwork({ directory }));
    expect(calls.asked).toEqual([
      [MACHINES.workstation, 'settings'],
      [MACHINES.mac, 'settings'],
    ]);
    expect(await offered('Workstation')).not.toContain('Update');
    await choose('Mac', 'Update');
    expect(calls.asked).toContainEqual([MACHINES.mac, 'update', '0.84.0']);
    expect(await offered('Mac')).not.toContain('Update');
  });

  describe('while the list stays open', () => {
    let visibility: DocumentVisibilityState = 'visible';
    beforeEach(() => {
      visibility = 'visible';
      vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
      vi.useFakeTimers();
    });
    afterEach(() => vi.restoreAllMocks());
    const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
    const turn = (to: DocumentVisibilityState) => {
      visibility = to;
      return act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    };
    const reads = () => calls.asked.filter(([, what]) => what === 'settings').length;
    const found = () => calls.set(MACHINES.workstation, { update: { version: '0.84.0' } });

    it('an update found later appears without reopening', async () => {
      await show();
      found();
      await wait(5 * 60_000);
      expect(await offered('Workstation')).toContain('Update');
    });

    it('a failed repeat keeps the button', async () => {
      await show();
      const before = reads();
      calls.refuse.add('settings');
      await wait(5 * 60_000);
      expect(reads()).toBeGreaterThan(before);
      expect(await offered('Mac')).toContain('Update');
    });

    it('a hidden window asks nothing, and is read again when it is back', async () => {
      await show();
      const before = reads();
      await turn('hidden');
      found();
      await wait(15 * 60_000);
      expect(reads()).toBe(before);
      await turn('visible');
      expect(reads()).toBe(before * 2);
      expect(await offered('Workstation')).toContain('Update');
    });

    it('a machine that hasn’t answered isn’t asked a second time', async () => {
      const answer = gate();
      calls.held.until = answer.until;
      await show();
      const before = reads();
      await wait(5 * 60_000);
      await turn('hidden');
      await turn('visible');
      expect(reads()).toBe(before);
      await answer.open();
    });

    it('leaving the page stops it', async () => {
      await show();
      await act(async () => root.render(null));
      const before = reads();
      await turn('hidden');
      await turn('visible');
      await wait(15 * 60_000);
      expect(reads()).toBe(before);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('an update that fails says so and can be tried again', async () => {
    await show();
    calls.refuse.add('update');
    await choose('Mac', 'Update');
    expect(toasts()).toEqual(['Couldn’t update Mac']);
    expect(await offered('Mac')).toContain('Update');
  });

  it('an update stays under way until the machine has it', async () => {
    vi.useFakeTimers();
    const network = await show();
    calls.slow.add(MACHINES.mac);
    await choose('Mac', 'Update');
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(updating('Mac')).toBe(true);
    await openRowMenu('Mac');
    expect((named('Updating', menu()) as HTMLButtonElement).disabled).toBe(true);
    await openRowMenu('Mac');
    calls.set(MACHINES.mac, { updating: undefined, update: null });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(updating('Mac')).toBe(false);
    expect(await offered('Mac')).not.toContain('Update');
    const asked = calls.asked.length;
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(calls.asked.length).toBe(asked);
    calls.set(MACHINES.mac, { update: { version: '0.85.0' } });
    await act(async () =>
      network.set({
        ...demoDirectory,
        machines: demoDirectory.machines.map((entry) =>
          entry.id === MACHINES.mac ? { ...entry, version: '0.84.0' } : entry,
        ),
      }),
    );
    expect(await offered('Mac')).toContain('Update');
  });

  const note = (name: string, label: string) =>
    row(name).querySelector(`[role="img"][aria-label="${label}"]`);

  it('one that didn’t install says which, on the row and the page, and can be tried again', async () => {
    vi.useFakeTimers();
    await show();
    calls.slow.add(MACHINES.mac);
    await choose('Mac', 'Update');
    calls.set(MACHINES.mac, { updating: undefined, updateFailed: { version: '0.84.0' } });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(note('Mac', '0.84.0 didn’t install')).not.toBeNull();
    expect(await offered('Mac')).toContain('Update');
    await click(row('Mac'));
    expect(text(main())).toContain('0.84.0 didn’t install');
    await click(named('Update', main()));
    expect(calls.asked.filter(([, what]) => what === 'update')).toHaveLength(2);
    expect(text(main())).not.toContain('didn’t install');
  });

  it('a machine that never comes back from its update can be tried again after a while', async () => {
    vi.useFakeTimers();
    await show();
    calls.slow.add(MACHINES.mac);
    await choose('Mac', 'Update');
    calls.refuse.add('settings');
    await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(updating('Mac')).toBe(true);
    const asked = calls.asked.length;
    for (let i = 0; i < 90; i++) {
      await act(async () => vi.advanceTimersByTimeAsync(4000));
      expect(toasts()).toEqual([]);
    }
    expect(updating('Mac')).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(calls.asked.length - asked).toBeLessThan(80);
  });

  it('an update that runs already is shown, also after leaving and coming back', async () => {
    vi.useFakeTimers();
    calls.set(MACHINES.mac, { updating: { version: '0.84.0', since: 1 } });
    await show();
    expect(updating('Mac')).toBe(true);
    await click(row('Mac'));
    expect(text(main().querySelector('dl button[aria-busy="true"]'))).toBe('Update');
    expect(calls.asked.some(([, what]) => what === 'update')).toBe(false);
    calls.set(MACHINES.mac, { updating: undefined, update: null });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(main().querySelector('dl button[aria-busy="true"]')).toBeNull();
  });

  it('trying again after a failure shows the new try, not the old failure', async () => {
    vi.useFakeTimers();
    calls.set(MACHINES.mac, { updateFailed: { version: '0.84.0' } });
    await show();
    expect(note('Mac', '0.84.0 didn’t install')).not.toBeNull();
    calls.slow.add(MACHINES.mac);
    await choose('Mac', 'Update');
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(note('Mac', '0.84.0 didn’t install')).toBeNull();
    expect(updating('Mac')).toBe(true);
  });

  it('an update whose answer is lost is looked up before it is called failed', async () => {
    vi.useFakeTimers();
    await show();
    calls.slow.add(MACHINES.mac);
    calls.lost.add('update');
    await choose('Mac', 'Update');
    expect(updating('Mac')).toBe(true);
    calls.set(MACHINES.mac, { updating: undefined, update: null });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(await offered('Mac')).not.toContain('Update');
    expect(toasts()).toEqual([]);
  });

  it('an update that ends without a result, and is still to be had, didn’t work', async () => {
    vi.useFakeTimers();
    await show();
    calls.slow.add(MACHINES.mac);
    await choose('Mac', 'Update');
    calls.set(MACHINES.mac, { updating: undefined });
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(toasts()).toEqual(['Couldn’t update Mac']);
    expect(await offered('Mac')).toContain('Update');
  });

  it('an update that never reached the machine says so within about a minute', async () => {
    vi.useFakeTimers();
    await show();
    calls.refuse.add('update');
    calls.refuse.add('settings');
    await choose('Mac', 'Update');
    expect(toasts()).toEqual([]);
    await act(async () => vi.advanceTimersByTimeAsync(61_000));
    expect(toasts()).toEqual(['Couldn’t update Mac']);
    expect(updating('Mac')).toBe(false);
  });

  it('a machine that needs repair says how, and offers no update that would fail again', async () => {
    calls.set(MACHINES.mac, { updateFailed: { version: '0.84.0', reason: 'repair_required' } });
    await show();
    const how = 'Run the installer on Mac to repair Conduit.';
    expect(note('Mac', how)).not.toBeNull();
    expect(await offered('Mac')).not.toContain('Update');
    await click(row('Mac'));
    expect(text(main())).toContain(how);
    await click(named('More'));
    expect(controls(document)).not.toContain('Update');
  });

  it('nobody reads on after leaving during an update', async () => {
    vi.useFakeTimers();
    await show();
    calls.slow.add(MACHINES.mac);
    await choose('Mac', 'Update');
    await act(async () => root.render(null));
    const asked = calls.asked.length;
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(calls.asked.length).toBe(asked);
  });

  it('many locked machines read the access requests once', async () => {
    const reads: string[] = [];
    const cloud: CloudReply = (route, request) => {
      reads.push(route);
      return route === 'GET access-requests'
        ? {
            ok: true,
            value: [
              { id: 'r1', from: PEOPLE.alex, on: { kind: 'machine', id: MACHINES.build }, at: 0 },
            ],
          }
        : demoCloud(route, request);
    };
    const locked = demoDirectory.machines.find(({ id }) => id === MACHINES.build);
    if (!locked) throw new Error('no locked machine');
    const more = Array.from({ length: 5 }, (_, i) => ({
      ...locked,
      id: `00000000-0000-4000-8000-00000000006${i}`,
      name: `Locked ${i}`,
    }));
    const directory = { ...demoDirectory, machines: [...demoDirectory.machines, ...more] };
    await show(LIST, createFakeNetwork({ directory, cloud }));
    expect(reads.filter((route) => route === 'GET access-requests')).toHaveLength(1);
    expect(text(row('Sam’s server'))).toContain('Asked');
    expect(controls(row('Locked 1'))).toContain('Ask for access');
  });

  it('without a locked machine nobody reads the access requests', async () => {
    const reads: string[] = [];
    const cloud: CloudReply = (route, request) => {
      reads.push(route);
      return demoCloud(route, request);
    };
    const machines = demoDirectory.machines.filter(({ access }) => access !== 'locked');
    await show(LIST, createFakeNetwork({ directory: { ...demoDirectory, machines }, cloud }));
    expect(reads).not.toContain('GET access-requests');
  });

  it('asks for access once, and shows that it did', async () => {
    const seen: [string, unknown][] = [];
    const replies: Record<string, unknown> = {};
    const request = {
      id: 'r1',
      from: PEOPLE.alex,
      on: { kind: 'machine', id: MACHINES.build },
      at: 0,
    };
    const cloud: CloudReply = (route, sent) => {
      if (route === 'POST access-requests') {
        replies['GET access-requests'] = [request];
        replies[route] = request;
      }
      return answering(replies, seen)(route, sent);
    };
    await show(LIST, createFakeNetwork({ cloud }));
    await click(named('Ask for access', row('Sam’s server')));
    expect(seen).toContainEqual([
      'POST access-requests',
      { body: { on: { kind: 'machine', id: MACHINES.build } } },
    ]);
    expect(controls(row('Sam’s server'))).toEqual(['Cancel your request']);
    expect(text(row('Sam’s server'))).toContain('Asked');
  });

  it('nothing matches, and Clear filters brings them back', async () => {
    await show();
    await click(named('Search', main()));
    await type(document.querySelector('.dash input') as HTMLElement, 'zzz');
    expect(text(main())).toContain('Nothing matches');
    await click(named('Clear filters'));
    expect(rows()).toHaveLength(5);
  });
});

describe('a machine’s page', () => {
  it('shows what runs, its programs, who has access and what it is', async () => {
    await show(at(MACHINES.workstation));
    expect([...main().querySelectorAll('h2')].map(text)).toEqual(['Running', 'Agents', 'Access']);
    expect([...main().querySelectorAll('.agent-row__title')].map(text)).toEqual([
      'Payment tests',
      'Deploy pipeline',
    ]);
    expect(main().querySelector('.agent-row__machine')).toBeNull();
    expect([...main().querySelectorAll('.machine__program')].map(text)).toEqual([
      'Claude Code2.4.1',
      'Codex0.92Sign in',
      'OpenCodeInstall',
    ]);
    expect([...main().querySelectorAll('.machine__access > li')].map(text)).toEqual([
      'AYou',
      'SSamPayment tests',
    ]);
    expect(text(main().querySelector('dl'))).toBe('SystemLinuxVersion0.83.0 Lite');
  });

  it('Sign in and Install open a terminal there', async () => {
    await show(at(MACHINES.workstation));
    await click(named('Sign in'));
    expect(calls.asked).toContainEqual([
      MACHINES.workstation,
      'setUp',
      { cli: 'cli:codex', step: 'login' },
    ]);
    expect(go).toHaveBeenLastCalledWith({
      view: 'editor',
      session: qualify(MACHINES.workstation, 'setup-1'),
    });
    await click(named('Install'));
    expect(calls.asked.at(-1)).toEqual([
      MACHINES.workstation,
      'setUp',
      { cli: 'opencode', step: 'install' },
    ]);
  });

  it('a terminal that couldn’t open says so and stays here', async () => {
    await show(at(MACHINES.workstation));
    calls.refuse.add('setUp');
    await click(named('Sign in'));
    expect(toasts()).toEqual(['Couldn’t open a terminal on Workstation']);
    expect(go).not.toHaveBeenCalled();
  });

  it('this computer is asked directly, and New agent and sessions leave its id out', async () => {
    const network = createFakeNetwork({ thisMachine: MACHINES.workstation });
    await show(at(MACHINES.workstation), network);
    expect(calls.asked[0][0]).toBeNull();
    await click(named('Sign in'));
    expect(go).toHaveBeenLastCalledWith({ view: 'editor', session: 'setup-1' });
    await click(named('New agent', main()));
    expect(network.asked).toEqual([['newAgent', {}]]);
  });

  it('New agent and Share are for this machine', async () => {
    const network = await show(at(MACHINES.workstation));
    await click(named('New agent', main()));
    await click(named('Share Workstation', main()));
    expect(network.asked).toEqual([
      ['newAgent', { machine: MACHINES.workstation }],
      ['share', { kind: 'machine', id: MACHINES.workstation }],
    ]);
  });

  it('renames through the machine itself', async () => {
    await show(at(MACHINES.workstation));
    await click(named('More'));
    await click(named('Rename'));
    await type(document.querySelector('[role="dialog"] input') as HTMLElement, 'Tower');
    await click(named('Save'));
    expect(calls.asked).toContainEqual([
      MACHINES.workstation,
      'change',
      { set: 'name', to: 'Tower' },
    ]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('a slow Remove leaves someone who went elsewhere where they are', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cloud: CloudReply = async (route, request) => {
      if (route !== 'DELETE devices/:id') return demoCloud(route, request);
      await gate;
      return { ok: true, value: {} };
    };
    await show(at(MACHINES.workstation), createFakeNetwork({ cloud }));
    await click(named('More'));
    await click(named('Remove'));
    await click(named('Remove', document.querySelector('[role="alertdialog"]') as HTMLElement));
    await click(document.querySelector('.dash__item') as HTMLElement);
    await click(row('Laptop'));
    go.mockClear();
    await act(async () => release());
    expect(go).not.toHaveBeenCalled();
  });

  describe('Remove', () => {
    const removing = async (cloud: CloudReply) => {
      const network = await show(at(MACHINES.workstation), createFakeNetwork({ cloud }));
      await click(named('More'));
      await click(named('Remove'));
      go.mockClear();
      return network;
    };
    const failing: CloudReply = (route, request) =>
      route === 'DELETE devices/:id' ? { ok: false, error: 'timeout' } : demoCloud(route, request);

    it('starts on Cancel, so Enter alone removes nothing', async () => {
      await removing(demoCloud);
      expect(document.activeElement).toBe(named('Cancel', asking()));
    });

    it('stays open until the Cloud answers, and takes one press', async () => {
      const { until, open } = gate();
      let sent = 0;
      await removing(async (route, request) => {
        if (route !== 'DELETE devices/:id') return demoCloud(route, request);
        sent++;
        await until;
        return { ok: true, value: {} };
      });
      await click(named('Remove', asking()));
      expect((named('Remove', asking()) as HTMLButtonElement).disabled).toBe(true);
      await click(named('Remove', asking()));
      expect(sent).toBe(1);
      await open();
      expect(asking()).toBeNull();
      expect(go).toHaveBeenLastCalledWith(LIST);
    });

    it('a lost answer looks whether the machine is gone before it says anything', async () => {
      vi.useFakeTimers();
      const network = await removing(failing);
      await click(named('Remove', asking()));
      expect(text(asking().querySelector('[role="alert"]'))).toBe('');
      await act(async () => network.set(without(MACHINES.workstation)));
      expect(asking()).toBeNull();
      expect(go).toHaveBeenLastCalledWith(LIST);
    });

    it('says why when the machine is still there, and can be tried again', async () => {
      vi.useFakeTimers();
      await removing(failing);
      await click(named('Remove', asking()));
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(text(asking().querySelector('[role="alert"]'))).not.toBe('');
      expect((named('Remove', asking()) as HTMLButtonElement).disabled).toBe(false);
      expect(go).not.toHaveBeenCalled();
    });
  });

  describe('a dialog follows its machine', () => {
    const settings = async () => {
      const network = await show(at(MACHINES.workstation));
      await click(named('Settings'));
      return network;
    };
    const renaming = async () => {
      const network = await show(at(MACHINES.workstation));
      await click(named('More'));
      await click(named('Rename'));
      return network;
    };
    for (const [name, open] of [
      ['Settings', settings],
      ['Rename', renaming],
    ] as const)
      for (const [how, after] of [
        ['is removed', without(MACHINES.workstation)],
        ['goes to someone else', changeMachine(MACHINES.workstation, { owner: PEOPLE.sam })],
      ] as const)
        it(`${name} closes when it ${how}, and stays closed`, async () => {
          const network = await open();
          expect(dialog()).not.toBeNull();
          await act(async () => network.set(after));
          expect(dialog()).toBeNull();
          await act(async () => network.set(demoDirectory));
          expect(dialog()).toBeNull();
        });

    it('Settings of a machine that goes offline changes nothing, and says why', async () => {
      const network = await settings();
      await act(async () => network.set(withOffline(demoDirectory, MACHINES.workstation)));
      for (const name of ['Start with the computer', 'Remote access'])
        expect((named(name) as HTMLButtonElement).disabled).toBe(true);
      expect(text(dialog())).toContain('Workstation is offline');
    });

    it('Settings shows the machine’s new name', async () => {
      const network = await settings();
      await act(async () => network.set(changeMachine(MACHINES.workstation, { name: 'Tower' })));
      expect(text(dialog())).toContain('Tower settings');
    });
  });

  it('a rename that failed says so and stays', async () => {
    await show(at(MACHINES.workstation));
    calls.refuse.add('change');
    await click(named('More'));
    await click(named('Rename'));
    await type(document.querySelector('[role="dialog"] input') as HTMLElement, 'Tower');
    await click(named('Save'));
    expect(text(dialog())).toContain('Couldn’t rename Workstation');
  });

  it('a rename whose answer was lost, but that happened, just closes', async () => {
    await show(at(MACHINES.workstation));
    calls.lost.add('change');
    await click(named('More'));
    await click(named('Rename'));
    await type(document.querySelector('[role="dialog"] input') as HTMLElement, 'Tower');
    await click(named('Save'));
    expect(dialog()).toBeNull();
  });

  it('a change is not taken back by a read that was asked for before it', async () => {
    await show(at(MACHINES.workstation));
    await click(named('Settings'));
    const before = named('Start with the computer').getAttribute('aria-checked');
    const late = Promise.withResolvers<void>();
    calls.held.until = late.promise;
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    calls.held.until = null;
    await click(named('Start with the computer'));
    const after = named('Start with the computer').getAttribute('aria-checked');
    expect(after).not.toBe(before);
    await act(async () => late.resolve());
    expect(named('Start with the computer').getAttribute('aria-checked')).toBe(after);
  });

  it('remote access that went off without an answer is off', async () => {
    vi.useFakeTimers();
    const network = await show(at(MACHINES.workstation));
    await click(named('Settings'));
    calls.lost.add('change');
    calls.refuse.add('settings');
    await click(named('Remote access'));
    expect(document.activeElement).toBe(named('Cancel', asking()));
    await click(named('Turn off'));
    expect(text(dialog())).not.toContain('Couldn’t save this');
    await act(async () =>
      network.set(changeMachine(MACHINES.workstation, { remoteAccess: false })),
    );
    expect(named('Remote access').getAttribute('aria-checked')).toBe('false');
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(text(dialog())).not.toContain('Couldn’t');
  });

  it('remote access the directory calls off is off, whatever the machine said before', async () => {
    const network = await show(at(MACHINES.workstation));
    await click(named('Settings'));
    expect(named('Remote access').getAttribute('aria-checked')).toBe('true');
    await act(async () =>
      network.set(changeMachine(MACHINES.workstation, { remoteAccess: false })),
    );
    expect(named('Remote access').getAttribute('aria-checked')).toBe('false');
    expect(text(dialog())).toContain('Turn it on at Workstation');
  });

  it('news that comes late takes the failure back', async () => {
    vi.useFakeTimers();
    const network = await show(at(MACHINES.workstation));
    await click(named('Settings'));
    calls.lost.add('change');
    calls.refuse.add('settings');
    await click(named('Remote access'));
    await click(named('Turn off'));
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(text(dialog())).toContain('Couldn’t save this');
    await act(async () =>
      network.set(changeMachine(MACHINES.workstation, { remoteAccess: false })),
    );
    expect(text(dialog())).not.toContain('Couldn’t');
  });

  it('settings that couldn’t be read can be read again', async () => {
    calls.refuse.add('settings');
    await show(at(MACHINES.workstation));
    await click(named('Settings'));
    expect(text(dialog())).toContain('Couldn’t load the settings');
    calls.refuse.delete('settings');
    h.asked.length = 0;
    await click(named('Try again'));
    expect(h.asked).toEqual([MACHINES.workstation]);
    expect(text(dialog())).not.toContain('Couldn’t load the settings');
    expect(named('Start with the computer')).toBeDefined();
  });

  it('a slow Sign in says so, and leaves someone who went elsewhere where they are', async () => {
    await show(at(MACHINES.workstation));
    const { until, open } = gate();
    calls.held.until = until;
    await click(named('Sign in'));
    expect(controls(main())).toContain('Opening');
    expect(controls(main())).toContain('Install');
    await click(document.querySelector('.dash__item') as HTMLElement);
    go.mockClear();
    await open();
    expect(go).not.toHaveBeenCalled();
    const [toast] = getToastsSnapshot();
    expect(toast.message).toBe('Codex is ready to sign in on Workstation');
    toast.action?.run();
    expect(go).toHaveBeenCalledWith({
      view: 'editor',
      session: qualify(MACHINES.workstation, 'setup-1'),
    });
  });

  it('a slow Sign in never covers a question that was opened meanwhile', async () => {
    await show(at(MACHINES.workstation));
    const { until, open } = gate();
    calls.held.until = until;
    await click(named('Sign in'));
    await click(named('More'));
    await click(named('Remove'));
    expect(asking()).not.toBeNull();
    go.mockClear();
    await open();
    expect(go).not.toHaveBeenCalled();
    expect(asking()).not.toBeNull();
    expect(toasts()).toEqual(['Codex is ready to sign in on Workstation']);
  });

  it('while access loads it says so, and not that nobody has any', async () => {
    const { until, open } = gate();
    const cloud: CloudReply = async (route, request) => {
      if (route === 'GET grants') await until;
      return demoCloud(route, request);
    };
    await show(at(MACHINES.workstation), createFakeNetwork({ cloud }));
    await untilSaid('Loading who has access');
    await open();
    expect(text(main())).not.toContain('Loading who has access');
    expect(text(main())).toContain('Payment tests');
  });

  it('an update under way is on the page too', async () => {
    vi.useFakeTimers();
    await show(at(MACHINES.mac));
    calls.slow.add(MACHINES.mac);
    await click(named('More'));
    await click(named('Update'));
    expect(text(main().querySelector('dl button[aria-busy="true"]'))).toBe('Update');
  });

  it('nothing running is just not there, and each section is named by its heading', async () => {
    const directory = { ...demoDirectory, sessions: [] };
    await show(at(MACHINES.workstation), createFakeNetwork({ directory }));
    expect([...main().querySelectorAll('h2')].map(text)).toEqual(['Agents', 'Access']);
    for (const section of main().querySelectorAll('.machine-page section')) {
      expect(section.getAttribute('aria-label')).toBeNull();
      const by = section.getAttribute('aria-labelledby') ?? '';
      expect(document.getElementById(by)?.tagName).toBe('H2');
    }
  });

  it('Remove asks first, then ends its access and leaves the page', async () => {
    const seen: [string, unknown][] = [];
    const cloud = answering({ 'DELETE devices/:id': {} }, seen);
    await show(at(MACHINES.workstation), createFakeNetwork({ cloud }));
    await click(named('More'));
    await click(named('Remove'));
    expect(seen.some(([route]) => route.startsWith('DELETE'))).toBe(false);
    expect(text(document.querySelector('[role="alertdialog"], [role="dialog"]'))).toContain(
      'It leaves your network at once.',
    );
    await click(
      named(
        'Remove',
        document.querySelector('.confirm, [role="alertdialog"], [role="dialog"]') as HTMLElement,
      ),
    );
    expect(seen).toContainEqual(['DELETE devices/:id', { params: { id: MACHINES.workstation } }]);
    expect(go).toHaveBeenLastCalledWith(LIST);
  });

  it('settings: start with the computer, and remote access, which warns before it goes off', async () => {
    await show(at(MACHINES.workstation));
    await click(named('Settings'));
    await click(named('Start with the computer'));
    expect(calls.asked).toContainEqual([
      MACHINES.workstation,
      'change',
      { set: 'startsWithComputer', to: false },
    ]);
    await click(named('Remote access'));
    expect(calls.asked.some(([, , sent]) => JSON.stringify(sent)?.includes('remoteAccess'))).toBe(
      false,
    );
    expect(text(document.body)).toContain('You can turn it on again only at Workstation.');
    await click(named('Turn off'));
    expect(calls.asked).toContainEqual([
      MACHINES.workstation,
      'change',
      { set: 'remoteAccess', to: false },
    ]);
    expect((named('Remote access') as HTMLButtonElement).disabled).toBe(true);
  });

  it('remote access goes on only at the machine itself', async () => {
    const directory = changeMachine(MACHINES.workstation, { remoteAccess: false });
    calls.refuse.add('settings');
    await show(at(MACHINES.workstation), createFakeNetwork({ directory }));
    await click(named('Settings'));
    const away = named('Remote access') as HTMLButtonElement;
    expect([away.disabled, away.getAttribute('aria-checked')]).toEqual([true, 'false']);
    expect(text(document.body)).toContain('Turn it on at Workstation');
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    calls = createFakeMachineCalls({ here: { remoteAccess: false } });
    h.machine = calls.on;
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await show(
      at(MACHINES.workstation),
      createFakeNetwork({ directory, thisMachine: MACHINES.workstation }),
    );
    await click(named('Settings'));
    await click(named('Remote access'));
    expect(calls.asked).toContainEqual([null, 'change', { set: 'remoteAccess', to: true }]);
  });

  it('a setting that couldn’t be saved goes back and says so', async () => {
    await show(at(MACHINES.workstation));
    await click(named('Settings'));
    calls.refuse.add('change');
    await click(named('Start with the computer'));
    expect(named('Start with the computer').getAttribute('aria-checked')).toBe('true');
    expect(text(document.querySelector('[role="alert"]'))).toBe('Couldn’t save this');
  });

  it('someone else’s machine has none of what only its owner can do', async () => {
    const agents = [{ cli: 'codex', state: 'not_installed', firstMessage: false, version: null }];
    const directory = changeMachine(MACHINES.sams, { agents });
    await show(at(MACHINES.sams), createFakeNetwork({ directory }));
    expect(text(main().querySelector('.machine__program'))).toBe('CodexNot installed');
    const all = controls(document);
    for (const name of ['Settings', 'More', 'New agent', 'Share Sam’s laptop', 'Install'])
      expect(all).not.toContain(name);
    expect(calls.asked).toEqual([]);
    expect([...main().querySelectorAll('.machine__access > li')].map(text)).toEqual(['SSam']);
  });

  it('starting agents there comes with that level of access', async () => {
    const directory = changeMachine(MACHINES.sams, { access: 'control-start' });
    const network = await show(at(MACHINES.sams), createFakeNetwork({ directory }));
    await click(named('New agent', main()));
    expect(network.asked).toEqual([['newAgent', { machine: MACHINES.sams }]]);
  });

  it('offline: since when, and nothing that needs it', async () => {
    const directory = withOffline(demoDirectory, MACHINES.workstation);
    await show(at(MACHINES.workstation), createFakeNetwork({ directory }));
    expect(text(main().querySelector('dl'))).toContain('Offline since');
    const all = controls(document);
    for (const name of ['Sign in', 'Install', 'New agent', 'Settings'])
      expect(all).not.toContain(name);
    await click(named('More'));
    expect((named('Rename') as HTMLButtonElement).getAttribute('aria-disabled')).toBe('true');
    expect(named('Remove').getAttribute('aria-disabled')).not.toBe('true');
  });

  it('locked: its person, and a request that can be taken back', async () => {
    const seen: [string, unknown][] = [];
    const request = {
      id: 'r1',
      from: PEOPLE.alex,
      on: { kind: 'machine', id: MACHINES.build },
      at: 0,
    };
    const replies: Record<string, unknown> = {
      'GET access-requests': [request],
      'DELETE access-requests/:id': {},
    };
    const cloud: CloudReply = (route, sent) => {
      if (route.startsWith('DELETE')) replies['GET access-requests'] = [];
      return answering(replies, seen)(route, sent);
    };
    await show(at(MACHINES.build), createFakeNetwork({ cloud }));
    expect(text(main().querySelector('.dash__content'))).toBe('SSamAsked');
    await click(
      named('Cancel your request', main().querySelector('.dash__content') as HTMLElement),
    );
    expect(seen).toContainEqual(['DELETE access-requests/:id', { params: { id: 'r1' } }]);
    expect(text(main().querySelector('.dash__content'))).toBe('SSamAsk for access');
    expect(controls(main().querySelector('.dash__content') as HTMLElement)).toEqual([
      'Ask for access',
    ]);
  });

  it('a machine that is no longer there says so', async () => {
    await show(at('00000000-0000-4000-8000-000000000099'));
    expect(text(main())).toContain('This machine is gone');
  });

  it('access that couldn’t be read says so and tries again', async () => {
    let up = false;
    const cloud: CloudReply = (route, request) =>
      route === 'GET grants' && !up
        ? { ok: false, error: 'cloud_unreachable' }
        : demoCloud(route, request);
    await show(at(MACHINES.workstation), createFakeNetwork({ cloud }));
    expect(text(main())).toContain('Couldn’t load who has access');
    up = true;
    await click(named('Try again'));
    expect(text(main())).toContain('Payment tests');
    expect(text(main())).not.toContain('Couldn’t load who has access');
  });
});

describe('Add a machine', () => {
  const command = () => text(document.querySelector('.add-machine__command code'));

  it('one command for each system, and Copy takes it', async () => {
    const copied: string[] = [];
    vi.stubGlobal('navigator', { clipboard: { writeText: async (t: string) => copied.push(t) } });
    await show();
    await click(named('Add a machine', main()));
    const unix = 'curl -fsSL https://conduit.example/install | sh';
    expect(command()).toBe(unix);
    await click(named('macOS'));
    expect(command()).toBe(unix);
    await click(named('Windows'));
    expect(command()).toBe('irm https://conduit.example/install.ps1 | iex');
    await click(named('Copy'));
    expect(copied).toEqual(['irm https://conduit.example/install.ps1 | iex']);
    expect(named('Copied')).toBeDefined();
  });

  it('waits, then names the machine that joined and opens it', async () => {
    const network = await show();
    await click(named('Add a machine', main()));
    const dialog = () => text(document.querySelector('[role="dialog"]'));
    expect(dialog()).toContain('Waiting');
    const [laptop] = demoDirectory.machines;
    const id = '00000000-0000-4000-8000-000000000050';
    const strange = '00000000-0000-4000-8000-000000000051';
    const others = { ...laptop, id: strange, name: 'Not mine', owner: PEOPLE.sam };
    await act(async () =>
      network.set({ ...demoDirectory, machines: [...demoDirectory.machines, others] }),
    );
    expect(dialog()).toContain('Waiting');
    const joined = { ...laptop, id, name: 'Tower' };
    await act(async () =>
      network.set({ ...demoDirectory, machines: [...demoDirectory.machines, joined] }),
    );
    expect(dialog()).toContain('Tower');
    expect(dialog()).not.toContain('Waiting');
    await click(named('Open', document.querySelector('[role="dialog"]') as HTMLElement));
    expect(go).toHaveBeenLastCalledWith(at(id));
  });

  it.each([
    ['comes online', { online: false }, {}],
    ['has another version', {}, { version: '0.84.0' }],
  ])('a listed machine that %s isn’t the one that joined', async (_, before, after) => {
    const network = await show(
      LIST,
      createFakeNetwork({ directory: changeMachine(MACHINES.mac, before) }),
    );
    await click(named('Add a machine', main()));
    await act(async () => network.set(changeMachine(MACHINES.mac, after)));
    expect(text(dialog())).toContain('Waiting');
    expect(text(dialog())).not.toContain('Mac ');
    expect(controls(dialog() as HTMLElement)).not.toContain('Open');
  });

  it('a build without a web address offers no command', async () => {
    const network = createFakeNetwork();
    await show(LIST, { ...network, store: { ...network.store, origin: null } });
    expect(controls(main())).not.toContain('Add a machine');
  });

  it('the first machine starts here', async () => {
    const directory = { ...demoDirectory, machines: [], sessions: [] };
    await show(LIST, createFakeNetwork({ directory }));
    await click(named('Add your first machine'));
    expect(command()).toContain('/install');
  });
});

describe('what the old links left behind', () => {
  // Only Desktop has it, and Desktop loads everything before it paints.
  beforeAll(loadEverything);
  const NOTICE: LinksReplaced = {
    machines: [{ id: 'old', name: 'Old server', system: 'linux' }],
    people: [],
    undelivered: [],
    rules: [],
    unreadable: [],
  };
  const TITLE = 'Links are now your network';
  let left: LinksReplaced | null;
  const get = vi.fn(async () => ({ ok: true, value: left }) as const);
  const dismiss = vi.fn(async () => {
    left = null;
    return { ok: true, value: left } as const;
  });
  beforeEach(() => {
    vi.clearAllMocks();
    left = NOTICE;
    h.links = { get, dismiss };
  });
  const offered = () => controls(main()).includes(TITLE);
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

  it('stays in Machines until it is dismissed', async () => {
    await show();
    expect(named(TITLE, main()).textContent).toBe('');
    expect(named(TITLE, main()).title).toBe(TITLE);
    await click(named(TITLE, main()));
    expect(text(dialog())).toContain('Old server');
    await click(named('Later', dialog() as HTMLElement));
    expect(offered()).toBe(true);
    await click(named(TITLE, main()));
    await click(named('Dismiss Old server', dialog() as HTMLElement));
    expect(dismiss).toHaveBeenCalledWith('old');
    expect(dialog()).toBeNull();
    expect(offered()).toBe(false);
  });

  it('goes when the engine has seen the last machine connect', async () => {
    const network = await show();
    expect(offered()).toBe(true);
    left = null;
    const [first] = demoDirectory.machines;
    const machines = [...demoDirectory.machines, { ...first, id: 'new', name: 'Old server' }];
    await act(async () => network.set({ ...demoDirectory, machines }));
    expect(offered()).toBe(false);
  });

  it('is there without any machine too, and not on a machine’s page', async () => {
    await show(LIST, createFakeNetwork({ directory: { ...demoDirectory, machines: [] } }));
    expect(offered()).toBe(true);
    await act(async () => root.render(null));
    await show(at(MACHINES.mac));
    expect(offered()).toBe(false);
  });

  it('is nothing when there was nothing, or in a browser', async () => {
    left = null;
    await show();
    expect(offered()).toBe(false);
    await act(async () => root.render(null));
    h.links = null;
    await show();
    expect(offered()).toBe(false);
  });
});
