import type { LibraryRoute } from '@conduit/protocol/network/cloud-caller';
import type { Directory } from '@conduit/protocol/network/directory';
import type { Collection, LibraryChange, libraryRoutes } from '@conduit/protocol/network/library';
import { useState } from 'react';
import type { z } from 'zod';
import { reviewDigest } from '../../../../../packages/client/dashboard/library/approval';
import {
  LibraryBridge,
  type LibraryCopyCalls,
  type LibraryMachine,
} from '../../../../../packages/client/dashboard/library/machine';
import { createFakeNetwork } from '../../../../../packages/client/dashboard/network.fake';
import { DashboardFrame } from '../../../../../packages/client/shell/dashboard-frame';
import type { DashboardPlace } from '../../../../../packages/client/shell/navigation';
import {
  DialogsContext,
  NavigationContext,
  type NetworkStore,
  NetworkStoreContext,
} from '../../../../../packages/client/shell/seams';
import { createSignedOutNetwork } from '../../../../../packages/client/shell/signed-out-network';

const me = 'a',
  other = 's',
  network = 'n',
  machine = 'Workstation';
const dir: Directory = {
  revision: 1,
  me,
  networks: [{ id: network, name: 'Studio', owner: me }],
  people: [
    { id: me, name: 'Alex', roles: [], lastSeen: 1 },
    { id: other, name: 'Sam', roles: [{ network, role: 'member' }], lastSeen: 1 },
  ],
  spaces: ['shop', 'infra'].map((name) => ({
    id: name,
    name,
    network,
    owner: me,
    people: name === 'shop' ? [me, other] : [me],
  })),
  machines: ['Laptop', machine, 'Mac'].map((name) => ({
    id: name,
    name,
    form: name === machine ? 'lite' : 'full',
    access: 'owner',
    system: 'linux',
    version: '1',
    owner: me,
    agents: [],
    online: true,
    lastSeen: 1,
    remoteAccess: true,
  })),
  sessions: [
    {
      machine,
      session: 'p',
      title: 'Payment tests',
      space: 'shop',
      harness: 'codex',
      state: 'idle',
      openedBy: null,
      controller: null,
      access: 'owner',
      lastActivity: 1,
    },
  ],
  connections: [],
};
/** Sent by a story to take Conduit Cloud away while the screen is open. */
export const cloudAway = 'library-demo-cloud-away';
const path = 'skills/code-review/SKILL.md',
  payment = 'shop/payment-rules.md',
  accounts = 'shop/test-accounts.md';
const original =
  '## When to use\nA finished change needs an independent read before it is merged.\n\n## Steps\n1. Read the plan the change was built from.\n2. Read the whole diff, then the files around it.\n3. Report each problem.';
const updated = original.replace(
  '3. Report each problem.',
  '3. Report each problem with the input that breaks it.\n4. For every retry, check what happens when the first try\n   succeeded but the answer was lost.',
);
const agent = { kind: 'agent', machine, person: other, session: 'p' } as const;
const sam = { kind: 'person', id: other } as const,
  alex = { kind: 'person', id: me } as const;
const now = Date.now(),
  day = 86400000;
const entries = [
  path,
  'skills/build-and-verify/SKILL.md',
  'skills/release-notes/SKILL.md',
  'AGENTS.md',
  payment,
  accounts,
];
export function createLibraryDemo(board: string) {
  const history = board === 'NT5_11';
  const changes: LibraryChange[] = [
    {
      id: 'review',
      base: 14,
      at: now,
      reason:
        board === 'NT5_04'
          ? 'Missed a retry bug twice'
          : board === 'NT6_04'
            ? 'I missed the same retry bug in two payment reviews.'
            : 'I missed the same retry bug in two reviews.',
      author: agent,
      state: 'pending',
      digest: '',
      files: [{ kind: 'put', path, previous: 'a'.repeat(64), content: { text: updated } }],
    },
    {
      id: 'other',
      base: 12,
      at: now - day,
      reason: 'New refund rule from finance',
      author: sam,
      state: 'out_of_date',
      digest: '',
      files: [
        {
          kind: 'put',
          path: payment,
          previous: 'b'.repeat(64),
          content: { text: 'Refund within 24 hours.' },
        },
      ],
    },
  ];
  /** What becomes of the first change once somebody has it open. */
  const later: Partial<LibraryChange> | undefined =
    board === 'updated'
      ? {
          files: [
            {
              kind: 'put',
              path,
              previous: 'a'.repeat(64),
              content: { text: `${updated}\n5. Name the file and line.` },
            },
          ],
        }
      : board === 'declined'
        ? { state: 'declined', declineReason: 'The steps already say this.' }
        : undefined;
  let opened = false;
  const versions = ['code-review', 'code-review', 'payment-rules.md', 'agent-home'].map(
    (note, i) => ({
      n: 15 - i,
      parent: 14 - i,
      note,
      at: i ? new Date(2026, 11, [22, 20, 18, 17][i], 12).getTime() : now,
      approvedBy: me,
      author: [agent, alex, sam, alex][i],
      commit: 'a'.repeat(64),
    }),
  );
  const collection = {
    id: 'skill',
    name: 'code-review',
    paths: [path],
    spaces: ['shop', 'infra'],
    agentRoles: ['Worker', 'Lead'],
    people: [],
  };
  const folderCollection = {
    id: 'e3cf2471-d8b0-46ac-b551-bba5f7ceabe0',
    name: 'agent-home',
    paths: ['agent-home'],
  };
  const collections = [
    collection,
    { ...collection, id: 'shop', name: 'Shop team', paths: ['shop'], agentRoles: [], spaces: [] },
  ];
  const tree = (changed: boolean) =>
    entries.map((p, i) => ({
      path: p,
      size: 100,
      kind: i < 3 ? ('skill' as const) : i === 3 ? ('instructions' as const) : ('doc' as const),
      oid: (changed && !i ? 'f' : String(i)).repeat(64),
    }));
  const copy: LibraryCopyCalls = {
    copy: async () =>
      board === 'expired'
        ? null
        : {
            network,
            person: me,
            networks: dir.networks,
            updated: now - 5 * 60_000,
            head: versions[0],
            collections,
            entries: tree(false),
          },
    copyFile: async () => ({ text: original }),
  };
  let away = board === 'offline' || board === 'expired';
  window.addEventListener(cloudAway, () => (away = true), { once: true });
  const state = createSignedOutNetwork();
  const store: NetworkStore = {
    ...state,
    directory: () => dir,
    thisMachine: machine,
    status: () => 'online',
    cloud: {
      call: async (route, ...rest) =>
        away
          ? { ok: false, error: 'cloud_unreachable' }
          : route === 'GET networks/:id/roles'
            ? { ok: true, value: [] as never }
            : state.cloud.call(route, ...rest),
      async library<K extends LibraryRoute>(
        _: string,
        key: K,
        request?: {
          params?: Record<string, string>;
          query?: unknown;
          body?: unknown;
        },
      ) {
        if (away) return { ok: false as const, error: 'cloud_unreachable' as const };
        const params = request?.params;
        const found = changes.find((c) => c.id === params?.id) ?? changes[0];
        const item = opened && found.id === 'review' ? { ...found, ...later } : found;
        if (key === 'GET changes/:id') opened = true;
        const result: Partial<Record<LibraryRoute, unknown>> = {
          'GET current': versions[0],
          'GET collections': collections,
          'PUT collections/:id': request?.body as Collection | undefined,
          'GET changes': changes.map(({ files, ...c }) => ({
            ...c,
            names: files.slice(0, 3).map((f) => (f.kind === 'rename' ? f.to : f.path)),
            count: files.length,
          })),
          'GET changes/:id': { ...item, digest: await reviewDigest(item) },
          'GET versions/:n/tree': tree(history && params?.n === '15'),
          'GET versions/:n/file': {
            text:
              request?.query &&
              typeof request.query === 'object' &&
              'path' in request.query &&
              request.query.path === path
                ? history && params?.n === '15'
                  ? updated
                  : original
                : 'For internal use.',
          },
          'GET history': versions,
          'GET applied': dir.machines.slice(0, 2).flatMap((m) =>
            ['claude', 'codex'].map((harness) => ({
              machine: m.id,
              harness,
              version: 15,
              state: m.id === machine && harness === 'claude' ? 'conflict' : 'up_to_date',
            })),
          ),
          'GET friction': {
            more: false,
            entries: [
              'Missed the same retry bug in two reviews',
              'Ran the whole test suite for a one-line change',
              'Asked for a decision that was already made',
            ].map((what, i) => ({
              what,
              id: String(i),
              by: [agent, { kind: 'folder', machine, person: me }, alex][i],
              at: now - [1200000, day, 4 * day][i],
              handled: !i,
            })),
          },
          'POST changes/:id/approve-options': { digest: await reviewDigest(item), options: {} },
          'POST erase-options': {
            paths: [accounts],
            recommended: [accounts],
            sameContent: [],
            options: {},
          },
        };
        return {
          ok: true as const,
          value: (result[key] ?? {}) as z.output<(typeof libraryRoutes)[K]['result']>,
        };
      },
    },
  };
  const done = async () => {};
  const local: LibraryMachine = {
    status: async () => ({
      folders: [],
      roles: ['Lead', 'Worker'],
      imports: [],
      refused: [],
      unsent: 0,
    }),
    folder: async () => ({
      token: 'demo',
      name: 'agent-home',
      collection: folderCollection,
      agentRoles: ['Worker', 'Lead'],
      total: 183020,
      files: Array.from({ length: 42 }, (_, i) =>
        i < 9 ? `skill${i}/SKILL.md` : i < 11 ? `folder${i}/AGENTS.md` : `note${i}.md`,
      ),
      excluded: ['.env.local', 'node_modules', '3 large images'].map((p, i) => ({
        path: p,
        reason: ['secret', 'never_served', 'large'][i],
      })),
    }),
    connect: async () => [],
    disconnect: done,
    locate: done,
    resolveFolder: done,
    folderCompare: async () => ({
      mine: { text: '#!/bin/sh\nnpm run verify:quick\n' },
      library: { text: '#!/bin/sh\nnpm run verify:quick\nsh tools/report.sh\n' },
    }),
    preview: async () => ({
      token: 'demo',
      files: [],
      conflicts: [{ harness: 'claude', path: 'CLAUDE.md', reason: 'conflict' }],
      interrupted: [],
    }),
    compare: async () => ({
      token: 'demo',
      mine: '## Reviews\nReview only when I ask.',
      library: '## Reviews\nReview every change before merging.',
    }),
    resolve: done,
    confirm: done,
    discard: done,
    off: done,
  };
  return { store, bridge: { machine: local, copy, sign: async () => ({}) } };
}
export function LibraryDemo({ board }: { board: string }) {
  const [{ store, bridge }] = useState(() => createLibraryDemo(board));
  const [{ dialogs }] = useState(createFakeNetwork);
  const [place, set] = useState<DashboardPlace>({
    view: 'dashboard',
    section: 'library',
    page: ['NT5_04', 'NT5_05', 'NT6_04', 'updated', 'declined'].includes(board)
      ? 'changes'
      : ['NT5_06', 'NT5_11', 'NT5_12'].includes(board)
        ? 'history'
        : ['NT5_07', 'NT5_08'].includes(board)
          ? 'machines'
          : board === 'NT5_09'
            ? 'friction'
            : undefined,
  });
  return (
    <LibraryBridge.Provider value={bridge}>
      <NetworkStoreContext.Provider value={store}>
        <NavigationContext.Provider
          value={{
            place,
            go(p) {
              if (p.view === 'dashboard') set(p);
            },
            back() {},
            forward() {},
          }}
        >
          <div style={{ position: 'absolute', inset: 'var(--gutter)' }}>
            <DialogsContext value={dialogs}>
              <DashboardFrame place={place} shown tools={{ needsYou: null, you: null }} />
            </DialogsContext>
          </div>
        </NavigationContext.Provider>
      </NetworkStoreContext.Provider>
    </LibraryBridge.Provider>
  );
}
