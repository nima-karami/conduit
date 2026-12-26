import type { Permission, Role } from '@conduit/protocol/network/access';
import type { ActivityEntry } from '@conduit/protocol/network/cloud-api';
import type { Directory } from '@conduit/protocol/network/directory';
import { type CloudReply, demoDirectory, MACHINES, PEOPLE, SPACES } from '../network.fake';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DAY = 86_400_000;
const NOW = Date.now();
export const HOME = demoDirectory.networks[0].id;
export const ROLES = {
  owner: uuid(40),
  admin: uuid(41),
  member: uuid(42),
  guest: uuid(43),
  reviewer: uuid(44),
};

const ALL: Permission[] = [
  'people.see-all',
  'machines.bring',
  'library.propose',
  'library.approve',
  'people.manage',
  'roles.manage',
  'library.collections',
  'activity.see',
  'network.manage',
];
const role = (id: string, name: string, permissions: Permission[], over: Partial<Role> = {}) => ({
  id,
  name,
  builtIn: true,
  permissions,
  maxLevel: 'control-start' as const,
  revision: 1,
  ...over,
});
export const demoRoles: Role[] = [
  role(ROLES.owner, 'Owner', ALL),
  role(ROLES.admin, 'Admin', ALL.slice(0, 8)),
  role(ROLES.member, 'Member', ALL.slice(0, 3)),
  role(ROLES.guest, 'Guest', []),
  role(ROLES.reviewer, 'Reviewer', ['people.see-all', 'library.propose'], {
    builtIn: false,
    maxLevel: 'view',
  }),
];

const person = (id: string, name: string, held: string): Directory['people'][number] => ({
  id,
  name,
  email: `${name.toLowerCase()}@example.com`,
  roles: [{ network: HOME, role: held }],
  lastSeen: NOW,
});
/** Alex owns the network; Sam is a Member and Priya a Reviewer, who can only view. */
export const peopleDirectory: Directory = {
  ...demoDirectory,
  networks: [{ ...demoDirectory.networks[0], name: 'Alex’s network' }],
  machines: demoDirectory.machines.map((entry) =>
    entry.owner === PEOPLE.sam
      ? {
          id: entry.id,
          owner: entry.owner,
          name: entry.id === MACHINES.build ? 'Sam’s server' : entry.name,
          access: 'locked' as const,
        }
      : entry,
  ),
  people: [
    person(PEOPLE.alex, 'Alex', ROLES.owner),
    person(PEOPLE.sam, 'Sam', ROLES.member),
    person(PEOPLE.jo, 'Priya', ROLES.reviewer),
  ],
};

export const GRANTS = { shop: uuid(50), search: uuid(51) };
const entry = (n: number, ago: number, over: Partial<ActivityEntry>): ActivityEntry => ({
  id: uuid(n),
  at: NOW - ago,
  who: PEOPLE.alex,
  what: 'shared',
  ...over,
});
export const demoPeopleAnswers: Record<string, unknown> = {
  'GET networks/:id/roles': demoRoles,
  'GET grants': [
    {
      id: GRANTS.shop,
      network: HOME,
      to: PEOPLE.sam,
      by: PEOPLE.alex,
      on: { kind: 'space', id: SPACES.shop },
      level: 'view',
      agentsToo: false,
      at: NOW,
    },
    {
      id: GRANTS.search,
      network: HOME,
      to: PEOPLE.alex,
      by: PEOPLE.sam,
      on: { kind: 'session', machine: MACHINES.sams, session: 'search' },
      level: 'view',
      agentsToo: false,
      at: NOW,
    },
  ],
  'GET networks/:id/invites': [
    {
      id: uuid(60),
      role: ROLES.guest,
      email: 'lee@example.com',
      shares: [],
      expiresAt: NOW + 6 * DAY,
      state: 'pending',
      waiting: null,
    },
  ],
  'GET memberships/suspended': [],
  'GET access-requests': [],
  'GET hand-overs': [],
  'GET networks/:id/activity': [
    entry(70, 14 * 60_000, { person: PEOPLE.sam, on: { kind: 'space', id: SPACES.shop } }),
    entry(71, DAY / 24, {
      who: PEOPLE.sam,
      what: 'machine-added',
      on: { kind: 'machine', id: MACHINES.build },
    }),
    entry(72, 1.2 * DAY, { who: PEOPLE.jo, what: 'joined', role: ROLES.reviewer }),
    entry(73, 1.3 * DAY, { what: 'role-edited', role: ROLES.reviewer }),
    entry(74, 3 * DAY, { what: 'library-approved' }),
  ],
};

/** Answers reads from `answers`, takes every change, and keeps what it was asked. */
export function createPeopleCloud(answers: Record<string, unknown> = {}) {
  const all: Record<string, unknown> = { ...demoPeopleAnswers, ...answers };
  const asked: { route: string; params?: Record<string, string>; body?: unknown }[] = [];
  const refusals = new Map<string, Awaited<ReturnType<CloudReply>>>();
  const cloud: CloudReply = (route, { params, body }) => {
    if (!route.startsWith('GET ')) asked.push({ route, params, body });
    const refusal = refusals.get(route);
    if (refusal) return refusal;
    if (route in all) return { ok: true, value: all[route] };
    return route.startsWith('GET ')
      ? { ok: false, error: 'cloud_unreachable' }
      : { ok: true, value: {} };
  };
  return { cloud, asked, refusals, answers: all };
}
