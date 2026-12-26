import type { Directory, Preferences, SessionEntry } from '@conduit/protocol/network/directory';
import type { NetworkResult } from '@conduit/protocol/network/result';
import type { Dialogs, NetworkStore } from '../shell/seams';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const PEOPLE = { alex: uuid(1), sam: uuid(2), jo: uuid(3) };
export const SPACES = { shop: uuid(20), infra: uuid(21) };
export const MACHINES = {
  laptop: uuid(10),
  workstation: uuid(11),
  mac: uuid(12),
  sams: uuid(13),
  build: uuid(14),
};
const NETWORK = uuid(30);
const NOW = Date.now();

type Machine = Extract<Directory['machines'][number], { online: boolean }>;
const machine = (id: string, name: string, over: Partial<Machine> = {}): Machine => ({
  id,
  owner: PEOPLE.alex,
  name,
  system: 'linux',
  form: 'full',
  version: '0.83.0',
  online: true,
  lastSeen: NOW,
  remoteAccess: true,
  access: 'owner',
  agents: [
    { cli: 'claude', state: 'ready', firstMessage: true, version: null },
    { cli: 'codex', state: 'ready', firstMessage: true, version: null },
  ],
  ...over,
});
let order = 0;
const session = (
  id: string,
  title: string,
  on: string,
  space: string,
  over: Partial<SessionEntry> = {},
): SessionEntry => ({
  machine: on,
  session: id,
  title,
  space,
  harness: 'claude',
  state: 'working',
  openedBy: null,
  controller: null,
  access: 'owner',
  lastActivity: NOW - order++ * 1000,
  ...over,
});

const checkout = { machine: MACHINES.laptop, session: 'checkout' };
const deploy = { machine: MACHINES.workstation, session: 'deploy' };
const search = { machine: MACHINES.sams, session: 'search' };
const docs = { machine: MACHINES.mac, session: 'docs' };
const message = (from: typeof checkout, to: typeof checkout): Directory['connections'][number] => ({
  kind: 'messages',
  from,
  to,
  state: 'active',
  lastActivity: NOW,
});

/** The people, machines, spaces and agents the network boards show. */
export const demoDirectory: Directory = {
  revision: 1,
  me: PEOPLE.alex,
  networks: [{ id: NETWORK, name: 'Alex', owner: PEOPLE.alex }],
  machines: [
    machine(MACHINES.laptop, 'Laptop'),
    machine(MACHINES.workstation, 'Workstation', {
      form: 'lite',
      agents: [
        { cli: 'claude', state: 'ready', firstMessage: true, version: '2.4.1' },
        { cli: 'cli:codex', state: 'not_signed_in', firstMessage: true, version: '0.92' },
        { cli: 'bash', state: 'ready', firstMessage: false, version: null },
        { cli: 'opencode', state: 'not_installed', firstMessage: false, version: null },
      ],
    }),
    machine(MACHINES.mac, 'Mac', { system: 'darwin' as Machine['system'] }),
    machine(MACHINES.sams, 'Sam’s laptop', { owner: PEOPLE.sam, access: 'control' }),
    { id: MACHINES.build, owner: PEOPLE.sam, name: 'Sam’s server', access: 'locked' },
  ],
  sessions: [
    session('checkout', 'Checkout refactor', MACHINES.laptop, SPACES.shop),
    session('payment', 'Payment tests', MACHINES.workstation, SPACES.shop, {
      harness: 'codex',
      state: 'needs_you',
      openedBy: checkout,
    }),
    session('cart', 'Cart page', MACHINES.mac, SPACES.shop, {
      harness: 'codex',
      openedBy: checkout,
    }),
    session('search', 'Search index', MACHINES.sams, SPACES.shop, { access: 'view' }),
    session('deploy', 'Deploy pipeline', MACHINES.workstation, SPACES.infra),
    session('cleanup', 'Log cleanup', MACHINES.laptop, SPACES.infra, {
      harness: 'codex',
      openedBy: deploy,
    }),
    session('docs', 'Docs site', MACHINES.mac, SPACES.infra, { state: 'idle' }),
  ],
  connections: [message(checkout, search), message(deploy, docs)],
  spaces: [
    {
      id: SPACES.shop,
      network: NETWORK,
      name: 'shop',
      owner: PEOPLE.alex,
      people: [PEOPLE.alex, PEOPLE.sam],
    },
    {
      id: SPACES.infra,
      network: NETWORK,
      name: 'infra',
      owner: PEOPLE.alex,
      people: [PEOPLE.alex],
    },
  ],
  people: [
    { id: PEOPLE.alex, name: 'Alex', roles: [{ network: NETWORK, role: uuid(32) }], lastSeen: NOW },
    { id: PEOPLE.sam, name: 'Sam', roles: [{ network: NETWORK, role: uuid(33) }], lastSeen: NOW },
    { id: PEOPLE.jo, name: 'Jo', roles: [{ network: NETWORK, role: uuid(33) }], lastSeen: NOW },
  ],
};

/** `directory` with some machines offline. */
export const withOffline = (directory: Directory, ...ids: string[]): Directory => ({
  ...directory,
  machines: directory.machines.map((entry) =>
    entry.access !== 'locked' && ids.includes(entry.id) ? { ...entry, online: false } : entry,
  ),
});

export type CloudReply = (
  route: string,
  request: { params?: Record<string, string>; body?: unknown; query?: unknown },
) => NetworkResult<unknown> | Promise<NetworkResult<unknown>>;

const READS: Record<string, unknown> = {
  'GET access-requests': [],
  'GET grants': [
    {
      id: uuid(40),
      network: NETWORK,
      to: PEOPLE.sam,
      on: { kind: 'session', machine: MACHINES.workstation, session: 'payment' },
      level: 'view',
      agentsToo: false,
      by: PEOPLE.alex,
      at: NOW,
    },
  ],
  'GET current': { n: 4 },
  'GET collections': [
    { spaces: [SPACES.shop], paths: ['shop', 'skills/code-review'] },
    { spaces: [SPACES.infra], paths: ['infra'] },
  ],
  'GET versions/:n/tree': [
    { path: 'shop/payment-rules.md', kind: 'doc' },
    { path: 'shop/test-accounts.md', kind: 'doc' },
    { path: 'skills/code-review/SKILL.md', kind: 'skill' },
    { path: 'skills/code-review/checklist.md', kind: 'other' },
    { path: 'infra-secret-plans.md', kind: 'doc' },
  ],
};
/** Answers reads as the boards show them, and accepts nothing else. */
export const demoCloud: CloudReply = (route) =>
  route in READS ? { ok: true, value: READS[route] } : { ok: false, error: 'cloud_unreachable' };

export function createFakeNetwork({
  directory: first = demoDirectory,
  status: firstStatus = 'online',
  thisMachine = null,
  cloud = demoCloud,
}: {
  directory?: Directory | null;
  status?: ReturnType<NetworkStore['status']>;
  thisMachine?: string | null;
  cloud?: CloudReply;
} = {}) {
  let directory = first;
  let status = firstStatus;
  let preferences: Preferences = { lastView: 'dashboard', showHiddenFolders: false, spaces: {} };
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  /** What the page asked the app to do. */
  const asked: (
    | ['newAgent', ...Parameters<Dialogs['newAgent']>]
    | ['share', unknown]
    | ['retry']
  )[] = [];
  const store: NetworkStore = {
    directory: () => directory,
    status: () => status,
    preferences: () => preferences,
    setPreferences(change) {
      preferences = { ...preferences, ...change };
      changed();
    },
    thisMachine,
    retry: () => void asked.push(['retry']),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    origin: 'https://conduit.example',
    cloud: {
      call: async (route, ...[request]) => (await cloud(route, request ?? {})) as never,
      library: async (_network, route, ...[request]) =>
        (await cloud(route, request ?? {})) as never,
    },
  };
  const dialogs: Dialogs = {
    newAgent: (at) => void asked.push(['newAgent', at]),
    share: (on) => void asked.push(['share', on]),
    endWithUnsavedText: () => false,
    moveAgent: () => false,
  };
  return {
    store,
    dialogs,
    asked,
    set(next: Directory | null, nextStatus = status) {
      directory = next;
      status = nextStatus;
      changed();
    },
  };
}
