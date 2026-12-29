// @vitest-environment jsdom
import { createCloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { MachineFacts } from '@conduit/protocol/network/machine-facts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFakeNetwork, demoDirectory, MACHINES } from '../dashboard/network.fake';
import { type NetworkStore, NetworkStoreContext } from '../shell/seams';
import { useMachineFacts, useSetMachineIcon } from './machine-facts';
import { MachineMark } from './machine-mark';

let root: Root;
let host: HTMLDivElement;
let seen: ReadonlyMap<string, MachineFacts>;
let setIcon: ReturnType<typeof useSetMachineIcon>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Watching({ watch }: { watch: boolean }) {
  seen = useMachineFacts(watch);
  setIcon = useSetMachineIcon();
  return null;
}
const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
async function show(store: NetworkStore, ...watches: boolean[]) {
  await act(async () =>
    root.render(
      <NetworkStoreContext value={store}>
        {watches.map((watch, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list only grows and shrinks at its end.
          <Watching key={at} watch={watch} />
        ))}
      </NetworkStoreContext>,
    ),
  );
  await pass(0);
}

const facts = (over: Partial<MachineFacts> = {}): MachineFacts => ({
  id: MACHINES.laptop,
  added: 1,
  icon: null,
  capacity: { processors: 8, memory: 2, arch: 'x64' },
  load: { processor: 5, processorRecent: 5, memoryUsed: 1, memoryTotal: 2, starting: 0 },
  ...over,
});
function cloud() {
  const state = {
    down: false as false | 'cloud_unreachable' | 'not_found',
    facts: [facts()],
    reads: 0,
  };
  const network = createFakeNetwork({
    cloud: (route) => {
      if (state.down) return { ok: false, error: state.down };
      if (route === 'GET machines') state.reads++;
      return { ok: true, value: { machines: state.facts } };
    },
  });
  return { state, ...network };
}

it('asks once without a watcher, and every 5 seconds with any number of them', async () => {
  const { store, state } = cloud();
  await show(store, false, false);
  await pass(30_000);
  expect(state.reads).toBe(1);
  await show(store, false, false, true, true);
  expect(state.reads).toBe(2);
  await pass(10_000);
  expect(state.reads).toBe(4);
  await show(store, false, false);
  await pass(30_000);
  expect(state.reads).toBe(4);
});

it('asks again soon, twice at most, while a machine that is on has sent no numbers', async () => {
  const { store, state } = cloud();
  state.facts = [facts({ load: null })];
  await show(store, true);
  await pass(700);
  expect(state.reads).toBe(2);
  await pass(700);
  expect(state.reads).toBe(3);
  await pass(4000);
  expect(state.reads).toBe(3);
  await show(store);
  state.facts = [facts()];
  await show(store, true);
  await pass(4000);
  expect(state.reads).toBe(4);
});

it('asks again when the set of machines changes, not when the directory only moves', async () => {
  const { store, state, set } = cloud();
  await show(store, false);
  await act(async () => set({ ...demoDirectory, revision: 2 }));
  expect(state.reads).toBe(1);
  await act(async () => set({ ...demoDirectory, machines: demoDirectory.machines.slice(1) }));
  expect(state.reads).toBe(2);
});

it('does not poll while the page is hidden', async () => {
  const { store, state } = cloud();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const turn = (to: 'visible' | 'hidden') =>
    act(async () => {
      visibility.mockReturnValue(to);
      document.dispatchEvent(new Event('visibilitychange'));
    });
  await show(store, true);
  await turn('hidden');
  await pass(30_000);
  expect(state.reads).toBe(1);
  await turn('visible');
  expect(state.reads).toBe(2);
});

it('keeps the numbers for 20 seconds after answers stop', async () => {
  const { store, state } = cloud();
  await show(store, true);
  state.down = 'cloud_unreachable';
  await pass(19_000);
  expect(seen.get(MACHINES.laptop)?.load).not.toBeNull();
  await pass(1000);
  expect(seen.get(MACHINES.laptop)).toEqual(facts({ load: null }));
});

it.each([true, false])(
  'asks again by itself after a first answer that failed (watched: %s)',
  async (watch) => {
    const { store, state } = cloud();
    state.down = 'cloud_unreachable';
    await show(store, watch);
    state.down = false;
    await pass(4000);
    expect(state.reads).toBe(0);
    await pass(1000);
    expect(state.reads).toBe(1);
    expect(seen.size).toBe(1);
  },
);

it('asks no more after an old Cloud’s first answer, until something watches again', async () => {
  const { store, state, set } = cloud();
  state.down = 'not_found';
  await show(store, true);
  state.down = false;
  await pass(30_000);
  await act(async () => set({ ...demoDirectory, machines: demoDirectory.machines.slice(1) }));
  expect(state.reads).toBe(0);
  expect(seen.size).toBe(0);
  await show(store);
  await show(store, true);
  expect(state.reads).toBe(1);
});

it('asks again after a failed first answer when the connection comes back', async () => {
  const { store, state, set } = cloud();
  state.down = 'cloud_unreachable';
  await show(store, false);
  await act(async () => set(demoDirectory, 'offline'));
  state.down = false;
  await act(async () => set(demoDirectory, 'online'));
  expect(state.reads).toBe(1);
  expect(seen.size).toBe(1);
});

it('forgets on sign-out, and ignores an answer that arrives after it', async () => {
  let answer: (() => void) | undefined;
  let reads = 0;
  const { store, set } = createFakeNetwork({
    cloud: () => {
      const value = { machines: [facts()] };
      if (reads++ === 0) return { ok: true, value };
      return new Promise((done) => {
        answer = () => done({ ok: true, value });
      });
    },
  });
  await show(store, true);
  await pass(5000);
  await act(async () => set(null, 'signed-out'));
  expect(seen.size).toBe(0);
  await act(async () => answer?.());
  await pass(30_000);
  expect(seen.size).toBe(0);
  expect(reads).toBe(2);
});

it('takes a newer answer with more in it, and draws the default for an icon it does not know', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({
      ok: true,
      value: {
        machines: [{ ...facts(), icon: 'teapot', cores: 8, load: { ...facts().load, swap: 1 } }],
        later: true,
      },
    }),
  );
  const caller = createCloudCaller({
    origin: 'https://conduit.example',
    token: async () => 'token',
  });
  const store = { ...cloud().store, cloud: caller };
  await act(async () =>
    root.render(
      <NetworkStoreContext value={store}>
        <Watching watch={false} />
        <MachineMark machine={MACHINES.laptop} form="lite" />
      </NetworkStoreContext>,
    ),
  );
  await vi.waitFor(() => expect(seen.get(MACHINES.laptop)).toEqual(facts()));
  expect(host.innerHTML).toContain('M4 4h0.01');
});

it('draws this computer with its chosen icon, and shows a change at once', async () => {
  const { store } = cloud();
  const mine = { ...store, thisMachine: MACHINES.laptop };
  await act(async () =>
    root.render(
      <NetworkStoreContext value={mine}>
        <Watching watch={false} />
        <MachineMark machine={null} />
      </NetworkStoreContext>,
    ),
  );
  await pass(0);
  const before = host.innerHTML;
  await act(async () => {
    expect(await setIcon(MACHINES.laptop, 'rocket')).toBe(true);
  });
  expect(host.innerHTML).not.toBe(before);
});
