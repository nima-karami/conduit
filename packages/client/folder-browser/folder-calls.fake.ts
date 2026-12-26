import type {
  FolderCalls,
  FolderEntry,
  FolderError,
  FolderListing,
} from '@conduit/protocol/network/folders';

type Details = { branch: string | null; agents: number };
export interface FakeMachine {
  calls: FolderCalls;
  /** Every request in order, so a test can say what was asked and what was not. */
  asked: { call: keyof FolderCalls; q: unknown }[];
  /** While set, every request answers with it. */
  fail: FolderError | null;
  /** While set, that folder alone answers with the error. */
  failAt: Map<string, FolderError>;
  /** Holds replies of one call until released. */
  hold(call: 'list' | 'details' | 'search'): () => void;
  remove(path: string): void;
  /** Holds each later reply of one call by itself, so they can arrive in any order. */
  queue(call: 'list' | 'search' | 'create' | 'recent'): (() => void)[];
}

/** The home of the disk that `createFakeMachine` stands on. */
export const HOME = '/home/alex';
export const WINDOWS_PLACE = {
  path: 'C:\\Users\\alex',
  home: 'C:\\Users\\alex',
  roots: ['C:\\', 'D:\\'],
};
const TREE: Record<string, readonly string[]> = {
  '/': ['home', 'srv'],
  '/home': ['alex'],
  [HOME]: ['downloads', 'work', 'my notes', '日本語'],
  [`${HOME}/work`]: ['api', 'docs-site', 'infra', 'notes', 'shop', 'shop-images', 'shop-old'],
  [`${HOME}/work/shop`]: ['src', 'test'],
};
const DETAILS: Record<string, Details> = {
  [`${HOME}/work/api`]: { branch: 'main', agents: 1 },
  [`${HOME}/work/docs-site`]: { branch: 'main', agents: 0 },
  [`${HOME}/work/infra`]: { branch: 'main', agents: 1 },
  [`${HOME}/work/shop`]: { branch: 'checkout-steps', agents: 1 },
  [`${HOME}/work/shop-old`]: { branch: 'v1', agents: 0 },
};

/** Stands in for the engine's folder service (lane C) with one small disk. */
export function createFakeMachine({
  last = `${HOME}/work`,
  recent = [`${HOME}/work/shop`, `${HOME}/work/infra`],
  locked = {},
  unreadable = [],
  many = 0,
  tree = TREE,
}: {
  last?: string | null;
  recent?: string[];
  /** Folder names in `work` that this person can't open. */
  locked?: Record<string, 'denied' | 'blocked'>;
  /** Folders in `work` that only the details show to be shut. */
  unreadable?: string[];
  /** Fills `work` with this many folders. */
  many?: number;
  tree?: Record<string, readonly string[]>;
} = {}): FakeMachine {
  const disk = new Map(Object.entries(tree).map(([path, names]) => [path, [...names]]));
  const work = `${HOME}/work`;
  if (many > 0)
    disk.set(
      work,
      Array.from({ length: many }, (_, i) => `folder-${String(i).padStart(4, '0')}`),
    );
  disk.set(work, [...(disk.get(work) ?? []), ...Object.keys(locked)]);
  const under = (path: string, name: string) => `${path === '/' ? '' : path}/${name}`;
  const parentOf = (path: string) =>
    path === '/' ? null : path.slice(0, path.lastIndexOf('/')) || '/';
  const exists = (path: string) => {
    const parent = parentOf(path);
    return parent === null || disk.get(parent)?.includes(path.slice(path.lastIndexOf('/') + 1));
  };
  const entry = (path: string, name: string): FolderEntry => ({
    name,
    path: under(path, name),
    access: (path === work && locked[name]) || 'ok',
  });
  const gates = new Map<string, Promise<void>>();

  const machine: FakeMachine = {
    asked: [],
    fail: null,
    failAt: new Map(),
    hold(call) {
      let release = () => {};
      gates.set(
        call,
        new Promise((resolve) => {
          release = () => {
            gates.delete(call);
            resolve();
          };
        }),
      );
      return () => release();
    },
    queue(call) {
      const held: (() => void)[] = [];
      const answer = machine.calls[call] as (q: never) => Promise<unknown>;
      const late = async (q: never) => {
        const reply = answer(q);
        await new Promise<void>((resolve) => held.push(resolve));
        return reply;
      };
      Object.assign(machine.calls, { [call]: late });
      return held;
    },
    remove(path) {
      const parent = parentOf(path);
      if (parent === null) return;
      disk.set(
        parent,
        (disk.get(parent) ?? []).filter((name) => under(parent, name) !== path),
      );
    },
    calls: {
      async list({ path, hidden }) {
        machine.asked.push({ call: 'list', q: { path, hidden } });
        await gates.get('list');
        const at = path === null || path === '~' ? HOME : path;
        const error = machine.fail ?? machine.failAt.get(at) ?? (exists(at) ? null : 'not-found');
        if (error) return { ok: false, error };
        const names = [...(disk.get(at) ?? []), '.config'].filter(
          (name) => hidden || !name.startsWith('.'),
        );
        const value: FolderListing = {
          path: at,
          parent: parentOf(at),
          home: HOME,
          roots: ['/'],
          entries: names.map((name) => entry(at, name)),
          truncated: false,
        };
        return { ok: true, value };
      },
      async recent() {
        machine.asked.push({ call: 'recent', q: {} });
        return machine.fail
          ? { ok: false, error: machine.fail }
          : { ok: true, value: { last, recent } };
      },
      async details({ paths }) {
        machine.asked.push({ call: 'details', q: { paths } });
        await gates.get('details');
        if (machine.fail) return { ok: false, error: machine.fail };
        return {
          ok: true,
          value: paths.map((path) => ({
            path,
            access: unreadable.some((name) => under(work, name) === path)
              ? ('denied' as const)
              : ('ok' as const),
            ...(DETAILS[path] ?? { branch: null, agents: 0 }),
          })),
        };
      },
      async search({ id, under: below, text }) {
        machine.asked.push({ call: 'search', q: { id, under: below, text } });
        await gates.get('search');
        if (machine.fail) return { ok: false, error: machine.fail };
        const matches = [...disk]
          .filter(([path]) => path === below || path.startsWith(under(below, '')))
          .flatMap(([path, names]) => names.map((name) => entry(path, name)))
          .filter(({ name }) => name.includes(text));
        return { ok: true, value: { matches, truncated: false } };
      },
      async cancelSearch(q) {
        machine.asked.push({ call: 'cancelSearch', q });
      },
      async create({ parent, name }) {
        machine.asked.push({ call: 'create', q: { parent, name } });
        if (machine.fail) return { ok: false, error: machine.fail };
        if (name.includes('/') || name === '..') return { ok: false, error: 'bad-name' };
        if (exists(under(parent, name))) return { ok: false, error: 'exists' };
        disk.set(parent, [...(disk.get(parent) ?? []), name].sort());
        return { ok: true, value: entry(parent, name) };
      },
    },
  };
  return machine;
}
