// @vitest-environment jsdom
import type { Directory } from '@conduit/protocol/network/directory';
import type {
  LinksReplaced,
  LinksReplacedCalls,
} from '@conduit/workspace/contracts/links-replaced';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const main = () => document.querySelector('main') as HTMLElement;
const card = (name: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('.machine-card')].find(
    (el) => el.querySelector('h2')?.textContent === name,
  );
  if (!found) throw new Error(`no card ${name}`);
  return found;
};
const controls = (within: ParentNode) =>
  [...within.querySelectorAll<HTMLElement>('button, [role="menuitem"], [role="switch"]')].map(
    (el) => el.getAttribute('aria-label') ?? el.textContent,
  );
const named = (name: string, within: ParentNode = document) => {
  const found = [
    ...within.querySelectorAll<HTMLElement>('button, input, [role="menuitem"], [role="switch"]'),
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
  it('a card each, with the agents there; the navigation counts them', async () => {
    await show();
    expect([...document.querySelectorAll('.machine-card h2')].map(text)).toEqual([
      'Laptop',
      'Workstation',
      'Mac',
      'Sam’s laptop',
      'Sam’s server',
    ]);
    expect(text(card('Workstation'))).toContain('Payment tests');
    expect(text(document.querySelector('.dash__item'))).toBe('Machines5');
  });

  it('a locked machine shows its name and owner and nothing else', async () => {
    await show();
    const locked = card('Sam’s server');
    expect(controls(locked)).toEqual(['Sam’s server', 'Ask for access']);
    expect(text(locked)).toBe('Sam’s serverAskS');
    expect(locked.querySelector('.person-mark')?.getAttribute('aria-label')).toBe('Sam');
    expect(calls.asked.some(([machine]) => machine === MACHINES.build)).toBe(false);
  });

  it('opens a machine by its name and an agent by its own', async () => {
    await show();
    await click(named('Deploy pipeline', card('Workstation')));
    expect(go).toHaveBeenLastCalledWith({
      view: 'editor',
      session: qualify(MACHINES.workstation, 'deploy'),
    });
    await click(named('Workstation', card('Workstation')));
    expect(go).toHaveBeenLastCalledWith(at(MACHINES.workstation));
  });

  it('many agents on one machine show a few and how many more', async () => {
    const [first] = demoDirectory.sessions;
    const sessions = Array.from({ length: 40 }, (_, i) => ({
      ...first,
      session: `s${i}`,
      title: `Agent ${i}`,
    }));
    await show(LIST, createFakeNetwork({ directory: { ...demoDirectory, sessions } }));
    expect(card('Laptop').querySelectorAll('li')).toHaveLength(6);
    await click(named('35 more', card('Laptop')));
    expect(go).toHaveBeenLastCalledWith(at(MACHINES.laptop));
  });

  it('Update shows only where there is one, and asks only my own machines that are on', async () => {
    const directory = withOffline(demoDirectory, MACHINES.laptop);
    await show(LIST, createFakeNetwork({ directory }));
    expect(calls.asked).toEqual([
      [MACHINES.workstation, 'settings'],
      [MACHINES.mac, 'settings'],
    ]);
    expect(controls(card('Workstation'))).not.toContain('Update');
    await click(named('Update', card('Mac')));
    expect(calls.asked).toContainEqual([MACHINES.mac, 'update', '0.84.0']);
    expect(controls(card('Mac'))).not.toContain('Update');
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
      expect(named('Update', card('Workstation'))).toBeDefined();
    });

    it('a failed repeat keeps the button', async () => {
      await show();
      const before = reads();
      calls.refuse.add('settings');
      await wait(5 * 60_000);
      expect(reads()).toBeGreaterThan(before);
      expect(named('Update', card('Mac'))).toBeDefined();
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
      expect(named('Update', card('Workstation'))).toBeDefined();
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
    await click(named('Update', card('Mac')));
    expect(toasts()).toEqual(['Couldn’t update Mac']);
    expect((named('Update', card('Mac')) as HTMLButtonElement).disabled).toBe(false);
  });

  it('an update stays under way until the machine has it', async () => {
    vi.useFakeTimers();
    const network = await show();
    calls.slow.add(MACHINES.mac);
    await click(named('Update', card('Mac')));
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(named('Updating', card('Mac')).getAttribute('aria-disabled')).toBe('true');
    calls.set(MACHINES.mac, { updating: undefined, update: null });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(controls(card('Mac'))).not.toContain('Updating');
    expect(controls(card('Mac'))).not.toContain('Update');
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
    expect(controls(card('Mac'))).toContain('Update');
  });

  it('one that didn’t install says which, on the card and the page, and can be tried again', async () => {
    vi.useFakeTimers();
    await show();
    expect(text(main())).not.toContain('didn’t install');
    calls.slow.add(MACHINES.mac);
    await click(named('Update', card('Mac')));
    calls.set(MACHINES.mac, { updating: undefined, updateFailed: { version: '0.84.0' } });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(text(card('Mac'))).toContain('0.84.0 didn’t install');
    expect(named('Update', card('Mac'))).toBeDefined();
    await click(named('Mac', card('Mac')));
    expect(text(main())).toContain('0.84.0 didn’t install');
    await click(named('Update', main()));
    expect(calls.asked.filter(([, what]) => what === 'update')).toHaveLength(2);
    expect(text(main())).not.toContain('didn’t install');
  });

  it('a machine that never comes back from its update can be tried again after a while', async () => {
    vi.useFakeTimers();
    await show();
    calls.slow.add(MACHINES.mac);
    await click(named('Update', card('Mac')));
    calls.refuse.add('settings');
    await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(controls(card('Mac'))).toContain('Updating');
    const asked = calls.asked.length;
    for (let i = 0; i < 90; i++) {
      await act(async () => vi.advanceTimersByTimeAsync(4000));
      expect(toasts()).toEqual([]);
    }
    expect(controls(card('Mac'))).not.toContain('Updating');
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(calls.asked.length - asked).toBeLessThan(80);
  });

  it('an update that runs already is shown, also after leaving and coming back', async () => {
    vi.useFakeTimers();
    calls.set(MACHINES.mac, { updating: { version: '0.84.0', since: 1 } });
    await show();
    await click(named('Updating', card('Mac')));
    await click(named('Mac', card('Mac')));
    expect(text(main().querySelector('dl'))).toContain('Updating');
    expect(calls.asked.some(([, what]) => what === 'update')).toBe(false);
    calls.set(MACHINES.mac, { updating: undefined, update: null });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(text(main())).not.toContain('Updating');
  });

  it('trying again after a failure shows the new try, not the old failure', async () => {
    vi.useFakeTimers();
    calls.set(MACHINES.mac, { updateFailed: { version: '0.84.0' } });
    await show();
    expect(text(card('Mac'))).toContain('0.84.0 didn’t install');
    calls.slow.add(MACHINES.mac);
    await click(named('Update', card('Mac')));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(text(card('Mac'))).not.toContain('didn’t install');
    expect(controls(card('Mac'))).toContain('Updating');
  });

  it('an update whose answer is lost is looked up before it is called failed', async () => {
    vi.useFakeTimers();
    await show();
    calls.slow.add(MACHINES.mac);
    calls.lost.add('update');
    await click(named('Update', card('Mac')));
    expect(controls(card('Mac'))).toContain('Updating');
    calls.set(MACHINES.mac, { updating: undefined, update: null });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(controls(card('Mac'))).not.toContain('Update');
    expect(toasts()).toEqual([]);
  });

  it('an update that ends without a result, and is still to be had, didn’t work', async () => {
    vi.useFakeTimers();
    await show();
    calls.slow.add(MACHINES.mac);
    await click(named('Update', card('Mac')));
    calls.set(MACHINES.mac, { updating: undefined });
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(toasts()).toEqual(['Couldn’t update Mac']);
    expect(controls(card('Mac'))).toContain('Update');
  });

  it('an update that never reached the machine says so within about a minute', async () => {
    vi.useFakeTimers();
    await show();
    calls.refuse.add('update');
    calls.refuse.add('settings');
    await click(named('Update', card('Mac')));
    expect(toasts()).toEqual([]);
    await act(async () => vi.advanceTimersByTimeAsync(61_000));
    expect(toasts()).toEqual(['Couldn’t update Mac']);
    expect(controls(card('Mac'))).not.toContain('Updating');
  });

  it('a machine that needs repair says how, and offers no update that would fail again', async () => {
    calls.set(MACHINES.mac, { updateFailed: { version: '0.84.0', reason: 'repair_required' } });
    await show();
    const how = 'Run the installer on Mac to repair Conduit.';
    expect(text(card('Mac'))).toContain(how);
    expect(controls(card('Mac'))).not.toContain('Update');
    await click(named('Mac', card('Mac')));
    expect(text(main())).toContain(how);
    await click(named('More'));
    expect(controls(document)).not.toContain('Update');
  });

  it('Update keeps the keyboard while it runs, and hands it to the machine after', async () => {
    vi.useFakeTimers();
    await show();
    calls.slow.add(MACHINES.mac);
    named('Update', card('Mac')).focus();
    await click(named('Update', card('Mac')));
    const running = named('Updating', card('Mac')) as HTMLButtonElement;
    expect(document.activeElement).toBe(running);
    expect(running.disabled).toBe(false);
    await click(running);
    expect(calls.asked.filter(([, what]) => what === 'update')).toHaveLength(1);
    calls.set(MACHINES.mac, { updating: undefined, update: null });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(document.activeElement).toBe(named('Mac', card('Mac')));
  });

  it('nobody reads on after leaving during an update', async () => {
    vi.useFakeTimers();
    await show();
    calls.slow.add(MACHINES.mac);
    await click(named('Update', card('Mac')));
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
    expect(text(card('Sam’s server'))).toContain('Asked');
    expect(controls(card('Locked 1'))).toContain('Ask for access');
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

  it('an offline machine says so once, on the card', async () => {
    await show(LIST, createFakeNetwork({ directory: withOffline(demoDirectory, MACHINES.mac) }));
    const marks = card('Mac').querySelectorAll('[role="img"][aria-label="Mac is offline"]');
    expect(marks).toHaveLength(1);
    expect(card('Mac').dataset.offline).toBe('true');
  });

  it('no agent programs is said, with a way to the page that installs them', async () => {
    const agents = [{ cli: 'claude', state: 'not_installed', firstMessage: false, version: null }];
    const directory = { ...changeMachine(MACHINES.mac, { agents }), sessions: [] };
    await show(LIST, createFakeNetwork({ directory }));
    expect(text(card('Mac'))).toContain('No agents installed');
    await click(named('Install', card('Mac')));
    expect(go).toHaveBeenLastCalledWith(at(MACHINES.mac));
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
    await click(named('Ask for access', card('Sam’s server')));
    expect(seen).toContainEqual([
      'POST access-requests',
      { body: { on: { kind: 'machine', id: MACHINES.build } } },
    ]);
    expect(controls(card('Sam’s server'))).toEqual(['Sam’s server', 'Cancel your request']);
    expect(text(card('Sam’s server'))).toContain('Asked');
  });

  it('nothing matches, and Clear filters brings them back', async () => {
    await show();
    await click(named('Search', main()));
    await type(document.querySelector('.dash input') as HTMLElement, 'zzz');
    expect(text(main())).toContain('Nothing matches');
    await click(named('Clear filters'));
    expect(document.querySelectorAll('.machine-card')).toHaveLength(5);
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
    await click(named('Laptop', card('Laptop')));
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
    expect(main().querySelector('[aria-label="Loading who has access"]')).not.toBeNull();
    await open();
    expect(main().querySelector('[aria-label="Loading who has access"]')).toBeNull();
    expect(text(main())).toContain('Payment tests');
  });

  it('an update under way is on the page too', async () => {
    vi.useFakeTimers();
    await show(at(MACHINES.mac));
    calls.slow.add(MACHINES.mac);
    await click(named('More'));
    await click(named('Update'));
    expect(text(main().querySelector('dl'))).toContain('Updating');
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
