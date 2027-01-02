import type { Decorator } from '@storybook/react-vite';
import { installTransport } from '../../../packages/client/bridge';
import type { createFakeMachineCalls } from '../../../packages/client/dashboard/machines/machine-calls.fake';
import type { FakeMachine } from '../../../packages/client/folder-browser/folder-calls.fake';
import { createRemoteCalls } from '../../../packages/client/host/remote-session';
import {
  NavigationContext,
  type NetworkStore,
  NetworkStoreContext,
} from '../../../packages/client/shell/seams';
import { ChannelClosed } from '../../../packages/protocol/network/channel';
import type { Directory, MachineEntry } from '../../../packages/protocol/network/directory';
import type { ConfigOp, ConfigReply } from '../../../packages/workspace/contracts/machine-config';

export const ALEX = '00000000-0000-4000-8000-000000000001';
export const WORKSTATION = '00000000-0000-4000-8000-000000000010';
const LAPTOP = '00000000-0000-4000-8000-000000000011';
const MAC = '00000000-0000-4000-8000-000000000012';

type OpenMachine = Extract<MachineEntry, { online: boolean }>;
export function machineEntry(over: Partial<OpenMachine> = {}): OpenMachine {
  return {
    id: WORKSTATION,
    owner: ALEX,
    name: 'Workstation',
    system: 'linux',
    form: 'lite',
    version: '1.0.0',
    online: true,
    lastSeen: 0,
    remoteAccess: true,
    access: 'owner',
    agents: [
      { cli: 'codex', state: 'ready', firstMessage: true, version: null },
      { cli: 'claude', state: 'ready', firstMessage: true, version: null },
    ],
    ...over,
  };
}
export const demoMachines: MachineEntry[] = [
  machineEntry(),
  machineEntry({ id: LAPTOP, name: 'Laptop', form: 'full', online: false }),
  machineEntry({ id: MAC, name: 'Mac', form: 'full', remoteAccess: false }),
];

export function createStoryStore(machines: MachineEntry[] = demoMachines): NetworkStore {
  const directory: Directory = {
    revision: 1,
    me: ALEX,
    networks: [],
    machines,
    sessions: [],
    connections: [],
    spaces: [],
    people: [],
  };
  return {
    directory: () => directory,
    status: () => 'online',
    preferences: () => null,
    setPreferences() {},
    thisMachine: null,
    origin: 'https://conduit.example',
    subscribe: () => () => {},
    retry() {},
    cloud: {
      // Any screen that lists machines reads their numbers; a story's machines have none.
      call: async (route, ..._request) => {
        if (route !== 'GET machines') throw new Error('A story has no Cloud');
        return { ok: true, value: { machines: [] } } as never;
      },
      library: async () => {
        throw new Error('A story has no Cloud');
      },
    },
  };
}
export const withStore =
  (store: NetworkStore): Decorator =>
  (Story) => (
    <NetworkStoreContext value={store}>
      <Story />
    </NetworkStoreContext>
  );

const navigation = {
  place: { view: 'editor', session: null } as const,
  go() {},
  back() {},
  forward() {},
};
export const withNavigation: Decorator = (Story) => (
  <NavigationContext value={navigation}>
    <Story />
  </NavigationContext>
);

type Calls = ReturnType<typeof createRemoteCalls>;

/** For a story's `beforeEach`: what each machine answers. The rest answers as if it were off. */
export const withMachines = (answers: () => (machine: string | null) => Partial<Calls>) => () => {
  const offline = createRemoteCalls(() => Promise.reject(new ChannelClosed('machine_offline')));
  const on = answers();
  return installTransport({
    post() {},
    attachSession: async () => false,
    subscribe: () => () => {},
    calls: (machine) => ({ ...offline, ...on(machine) }),
    control() {},
    personAsks() {},
    shell: {
      tray: false,
      globalShortcut: false,
      systemPicker: false,
      webTabs: false,
      startWithComputer: false,
      windowControls: false,
      nativeDrag: false,
    },
  });
};
export const useMachineFolders = (create: () => FakeMachine) =>
  withMachines(() => {
    const { calls } = create();
    return () => ({ folders: calls });
  });
export const useMachineCalls = (create: () => ReturnType<typeof createFakeMachineCalls>) =>
  withMachines(() => {
    const { on } = create();
    return (machine) => ({ machine: on(machine) });
  });
export const useMachineConfigs = (answer: (op: ConfigOp) => ConfigReply | Promise<ConfigReply>) =>
  withMachines(() => () => ({ config: async (op) => answer(op) }));
export const useMachineUpload = (upload: Calls['upload']) => withMachines(() => () => ({ upload }));
/** What each machine answers when its settings are read or saved. Without one it never answers. */
export const useMachineConfig = (reply?: ConfigReply) =>
  useMachineConfigs(() => reply ?? new Promise<ConfigReply>(() => {}));
