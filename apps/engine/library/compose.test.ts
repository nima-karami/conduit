import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import promises, { rm as remove } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { createMachineSettings } from './apply/materializer';
import { composeLibrary, finishLibraryRemovals, removeLibraryCopy } from './compose';
import { createMirror } from './mirror';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, rm: vi.fn(fs.rm) };
});

it('replaces a mirror key whose first write was cut off', async () => {
  const person = randomUUID();
  const directory = testTempDir('library-key-');
  const deps = {
    directory,
    cloud: { library: vi.fn() },
    network: {
      self: () => ({ person, device: randomUUID() }),
      networks: () => [],
      onEvent: () => () => {},
    },
    sessions: {
      running: () => [],
      all: () => [],
      roots: () => [],
      role: () => '',
      space: () => null,
    },
  };
  const own = join(directory, 'library', createHash('sha256').update(person).digest('hex'));
  await composeLibrary(deps).module.close();
  for (const length of [0, 7]) {
    writeFileSync(join(own, 'mirror.key'), Buffer.alloc(length));
    await composeLibrary(deps).module.close();
    expect(readFileSync(join(own, 'mirror.key'))).toHaveLength(32);
  }
});

it('binds the picker and pending preview to just one local connection and keeps the mirror key on restart', async () => {
  const network = randomUUID(),
    person = randomUUID(),
    device = randomUUID();
  const directory = testTempDir('library-engine-');
  const deps = {
    directory,
    cloud: { library: vi.fn() },
    network: {
      self: () => ({ person, device }),
      networks: () => [{ id: network, owner: person, name: 'n' }],
      onEvent: () => () => {},
    },
    sessions: {
      running: () => [],
      all: () => [],
      roots: () => [],
      role: () => '',
      space: () => null,
    },
  };
  const first = composeLibrary(deps);
  const key = () =>
    readFileSync(
      join(directory, 'library', createHash('sha256').update(person).digest('hex'), 'mirror.key'),
    );
  const before = key();
  try {
    const pick = vi.fn(async () => testTempDir('preview-'));
    const phone = first.machine({ via: 'client', person, device });
    // Its picker would show on this computer, so the client sends what it chose.
    await expect(phone.folder({ network })).rejects.toThrow('Choose a folder in the app.');
    await expect(phone.locate({ network, prefix: 'Docs' })).rejects.toThrow(
      'Choose a folder in the app.',
    );
    const root = realpathSync(testTempDir('chosen-'));
    writeFileSync(join(root, 'a.md'), 'text');
    expect(await phone.folder({ network, root })).toMatchObject({
      name: basename(root),
      files: [`${basename(root)}/a.md`],
    });
    await expect(first.machine('local').folder({ network })).rejects.toThrow(
      'Choose a folder in the app.',
    );
    const preview = await first.machine('local', pick).folder({ network });
    expect(preview?.token).toBeTruthy();
    expect(pick).toHaveBeenCalledOnce();
  } finally {
    await first.module.close();
  }
  const second = composeLibrary(deps);
  try {
    expect(key()).toEqual(before);
    expect(before).toHaveLength(32);
  } finally {
    await second.module.close();
  }
});

function account() {
  const person = randomUUID(),
    device = randomUUID(),
    network = randomUUID(),
    directory = testTempDir('library-copy-');
  let signedIn = true;
  const deps = {
    homes: {
      homeDir: join(directory, 'home'),
      claude: join(directory, 'home', '.claude'),
      codex: join(directory, 'home', '.codex'),
    },
    directory,
    cloud: { library: vi.fn().mockResolvedValue({ ok: false, error: 'cloud_unreachable' }) },
    network: {
      self: () => (signedIn ? { person, device } : null),
      networks: () => [{ id: network, owner: person, name: 'test' }],
      onEvent: () => () => {},
    },
    sessions: {
      running: () => [],
      all: () => [],
      roots: () => [],
      role: () => '',
      space: () => null,
    },
  };
  const folder = (id: string) =>
    join(directory, 'library', createHash('sha256').update(id).digest('hex'));
  return {
    deps,
    person,
    network,
    root: folder(person),
    other: folder(randomUUID()),
    leave: () => {
      signedIn = false;
    },
  };
}

it('opens a copy sealed before it carried the network’s name, and the next refresh adds it', async () => {
  const { deps, root, person, network } = account();
  const first = composeLibrary(deps);
  await first.module.close();
  const answers: Record<string, unknown> = { 'GET current': null, 'GET collections': [] };
  const cloud = {
    library: vi.fn(async (_network: string, route: string) => ({
      ok: true,
      value: answers[route],
    })),
  } as unknown as Parameters<typeof createMirror>[2];
  const mirror = createMirror(root, readFileSync(join(root, 'mirror.key')), cloud, Date.now);
  try {
    await mirror.sync(network, person);
    expect(mirror.held(person)).toEqual([{ id: network, name: 'Library', owner: person }]);
    const owner = randomUUID();
    await mirror.sync(network, person, { name: 'Shared', owner });
    expect(mirror.held(person)).toEqual([{ id: network, name: 'Shared', owner }]);
    expect(mirror.held(randomUUID())).toEqual([]);
  } finally {
    mirror.close();
  }
});

it('a network someone else owns cannot supply settings to this machine', async () => {
  const { deps, network } = account();
  const other = randomUUID();
  deps.network.networks = () => [{ id: network, owner: other, name: 'shared' }];
  const library = composeLibrary(deps);
  try {
    await expect(library.machine('local').preview({ network, choices: [] })).rejects.toThrow(
      'Settings unavailable.',
    );
    expect(library.module.settings).toBeUndefined();
  } finally {
    await library.module.close();
  }
});

it('keeps the offline Library across shutdown and purges only the signed-out account on removal', async () => {
  const { deps, root, other, leave, person, network } = account();
  const first = composeLibrary(deps);
  await first.module.start();
  await first.module.refresh();
  await first.module.close();
  const key = readFileSync(join(root, 'mirror.key'));
  const mirror = createMirror(root, key, deps.cloud, Date.now);
  const connected = testTempDir('personal-');
  const original = join(connected, 'original');
  writeFileSync(original, 'original');
  mirror.save(
    network,
    `folders:${person}`,
    Buffer.from(
      JSON.stringify([
        {
          root: connected,
          person,
          base: [],
          pending: [],
          version: 1,
          prefix: 'docs',
          exclude: [],
          ready: true,
        },
      ]),
    ),
  );
  mirror.save(network, 'proposal:local', Buffer.from('not sent'));
  mirror.close();
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'mirror.key'), 'other');
  const next = composeLibrary(deps);
  expect(readFileSync(join(root, 'mirror.key'))).toEqual(key);
  leave();
  await Promise.all([next.signOut(), next.signOut()]);
  await next.module.close();
  expect(existsSync(root)).toBe(false);
  expect(readFileSync(original, 'utf8')).toBe('original');
  expect(readFileSync(join(other, 'mirror.key'), 'utf8')).toBe('other');
  await expect(next.machine('local').status({ network })).rejects.toThrow();
});
it.each([
  'normal',
  'retry',
  'reapply',
  'other',
  'settle',
  'edited',
  'untrusted',
  'moved',
  'default',
  'slash',
  'binary',
  'partial',
  'foreign',
])('removes recorded settings after restart and preserves personal edits (%s)', async (mode) => {
  const { deps, root, person, network } = account();
  const first = composeLibrary(deps);
  await first.module.close();
  const profile =
    mode === 'untrusted' || mode === 'moved' || mode === 'slash'
      ? testTempDir('profile-')
      : deps.homes.claude;
  mkdirSync(profile, { recursive: true });
  const file = join(profile, 'CLAUDE.md');
  writeFileSync(file, 'personal');
  async function apply(root: string, person: string) {
    const mirror = createMirror(root, readFileSync(join(root, 'mirror.key')), deps.cloud, Date.now);
    try {
      mirror.save(
        network,
        'head',
        Buffer.from(
          JSON.stringify({
            network,
            person,
            version: { n: 1, commit: 'a'.repeat(64) },
            entries: [{ path: 'materialization.json', oid: 'manifest' }],
            updated: Date.now(),
          }),
        ),
      );
      mirror.save(
        network,
        'manifest',
        Buffer.from(JSON.stringify({ claude: [{ kind: 'block', text: 'shared' }] })),
      );
      const settings = createMachineSettings(
        { network, person, profiles: { claude: { root: profile } } },
        join(root, 'apply'),
        mirror,
        deps.cloud,
        () => person,
      );
      const who = { person, via: 'client' as const };
      await settings.confirm(who, settings.preview(who).token);
      expect(readFileSync(file, 'utf8')).toContain('shared');
    } finally {
      mirror.close();
    }
  }
  await apply(root, person);
  if (mode === 'slash') deps.homes.claude = profile;
  if (mode === 'default' || mode === 'moved') deps.homes.claude = testTempDir('new-home-');
  const next = composeLibrary(deps);
  const temp = `${file}.tmp-345-2`;
  const original = readFileSync(file, 'utf8');
  writeFileSync(temp, original);
  writeFileSync(`${file}.tmp-345-3`, 'personal backup');
  if (mode === 'slash') deps.homes.claude += '/';
  if (mode === 'binary') writeFileSync(`${file}.tmp-345-4`, Buffer.from([255]));
  if (mode === 'partial') writeFileSync(temp, original.slice(0, original.indexOf('shared') + 4));
  if (mode === 'foreign') {
    const journal = join(root, 'apply', network, person, 'claude', 'materialization.json');
    const content = JSON.parse(readFileSync(journal, 'utf8'));
    content.consent.person = randomUUID();
    writeFileSync(journal, JSON.stringify(content));
    await expect(next.signOut()).rejects.toThrow();
    expect(readFileSync(file, 'utf8')).toBe(original);
    return;
  }
  if (mode === 'moved') {
    await next.module.close();
    writeFileSync(`${root}.remove`, person);
    await expect(finishLibraryRemovals(deps.directory, deps.homes)).rejects.toThrow();
    await finishLibraryRemovals(deps.directory, deps.homes);
    const fresh = composeLibrary(deps);
    await fresh.module.close();
    expect(readFileSync(file, 'utf8')).toBe(original);
    const parent = join(deps.directory, 'library');
    const aside = readdirSync(parent).find((name) => name.startsWith('settings-'));
    expect(aside).toBeUndefined();
    expect(existsSync(join(root, 'apply'))).toBe(false);
    return;
  }
  if (mode === 'untrusted') {
    await expect(next.signOut()).rejects.toThrow();
    expect(readFileSync(file, 'utf8')).toBe(original);
    expect(existsSync(temp)).toBe(true);
    expect(existsSync(join(root, 'mirror.key'))).toBe(false);
    return;
  }
  if (['retry', 'reapply', 'other', 'settle'].includes(mode)) {
    if (mode === 'settle') {
      mkdirSync(`${file}.blocked`);
      renameSync(file, join(profile, 'saved'));
      renameSync(`${file}.blocked`, file);
      const wait = Promise.withResolvers<void>();
      const rm = promises.rm;
      const spy = vi
        .mocked(remove)
        .mockClear()
        .mockImplementation(async (path, options) => {
          if (path === join(root, 'mirror.key')) throw Error('locked');
          if (path === join(root, 'library.sqlite')) await wait.promise;
          return rm(path, options);
        });
      try {
        let settled = false;
        const failed = next.signOut().catch(() => {
          settled = true;
        });
        await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(5));
        expect(settled).toBe(false);
        wait.resolve();
        await failed;
        expect(settled).toBe(true);
      } finally {
        wait.resolve();
        spy.mockRestore();
      }
      return;
    }
    renameSync(file, join(profile, 'saved'));
    mkdirSync(file);
    await expect(next.signOut()).rejects.toThrow(/local Library/);
    expect(existsSync(join(root, 'mirror.key'))).toBe(false);
    expect(existsSync(join(root, 'library.sqlite'))).toBe(false);
    expect(existsSync(join(root, 'apply', network, person, 'claude', 'materialization.json'))).toBe(
      true,
    );
    renameSync(file, join(profile, 'parked'));
    renameSync(join(profile, 'saved'), file);
    if (mode !== 'retry') {
      writeFileSync(file, 'personal');
      const who = mode === 'other' ? randomUUID() : person;
      const identity = deps.network.self();
      if (!identity) throw Error('Missing identity.');
      const fresh = composeLibrary({
        ...deps,
        network: { ...deps.network, self: () => ({ ...identity, person: who }) },
      });
      await fresh.module.close();
      const parent = join(deps.directory, 'library');
      const current = readdirSync(parent).find((name) =>
        existsSync(join(parent, name, 'mirror.key')),
      );
      if (!current) throw Error('Missing fresh copy.');
      await apply(join(parent, current), who);
      await finishLibraryRemovals(deps.directory, deps.homes);
      await next.signOut();
      expect(existsSync(join(parent, current, 'mirror.key'))).toBe(true);
      expect(readFileSync(file, 'utf8')).toBe(original);
      return;
    }
  }
  if (mode === 'edited') writeFileSync(file, 'my replacement');
  if (mode === 'retry') {
    await finishLibraryRemovals(deps.directory, deps.homes);
  } else await next.signOut();
  expect(existsSync(temp)).toBe(false);
  expect(readFileSync(`${file}.tmp-345-3`, 'utf8')).toBe('personal backup');
  expect(readFileSync(file, 'utf8')).toBe(mode === 'edited' ? 'my replacement' : 'personal');
  expect(existsSync(root)).toBe(false);
});

it('counts only distinct local proposals at risk for the person and network after restart', async () => {
  const { deps, network, person, root } = account();
  const first = composeLibrary(deps);
  expect(await first.machine('local').status({ network })).toMatchObject({ unsent: 0 });
  await first.module.close();
  const mirror = createMirror(root, readFileSync(join(root, 'mirror.key')), deps.cloud, Date.now);
  const draft = () => ({
    id: randomUUID(),
    base: 1,
    reason: 'change',
    files: [{ kind: 'put' as const, path: 'notes/doc', previous: null, content: { text: 'edit' } }],
  });
  try {
    const queued = draft(),
      refused = draft(),
      sent = draft();
    for (const proposal of [queued, queued, refused, sent])
      mirror.enqueue(network, proposal, person, 'writer');
    mirror.sent(network, sent.id);
    mirror.refuse(network, { body: refused, person, role: 'writer' }, 'stale');
    mirror.enqueue(randomUUID(), draft(), person, 'writer');
    mirror.enqueue(network, draft(), randomUUID(), 'writer');
  } finally {
    mirror.close();
  }
  const next = composeLibrary(deps);
  try {
    expect(await next.machine('local').status({ network })).toMatchObject({
      unsent: 2,
      refused: [{ error: 'stale' }],
    });
  } finally {
    await next.module.close();
  }
});

it.each(['close', 'signOut'] as const)(
  '%s aborts every in-flight Library call even if the Cloud never settles',
  async (operation) => {
    const { deps, network, person, root } = account();
    const second = randomUUID();
    deps.network.networks = () =>
      [network, second].map((id) => ({ id, owner: person, name: 'test' }));
    deps.cloud.library.mockImplementation(() => new Promise(() => {}));
    const instance = composeLibrary(deps);
    await instance.module.start();
    await vi.waitFor(() => expect(deps.cloud.library).toHaveBeenCalledTimes(2));
    const calls = deps.cloud.library.mock.calls;
    const start = performance.now();
    const stopped = operation === 'close' ? instance.module.close() : instance.signOut();
    expect(calls[0][2]?.signal?.aborted).toBe(true);
    expect(calls[1][2]?.signal).toBe(calls[0][2]?.signal);
    await stopped;
    expect(existsSync(root)).toBe(operation === 'close');
    expect(performance.now() - start).toBeLessThan(1000);
    expect(deps.cloud.library).toHaveBeenCalledTimes(2);
  },
);

it('retires the connection immediately even while the network still reports the same person', async () => {
  const { deps, network } = account();
  const instance = composeLibrary(deps);
  const calls = instance.machine('local');
  const stopped = instance.signOut();
  await expect(calls.status({ network })).rejects.toThrow();
  await stopped;
});
it('removes the copy even when the last refresh fails', async () => {
  const { deps, root } = account();
  const instance = composeLibrary(deps);
  deps.network.networks = () => {
    throw Error('refresh failed');
  };
  const refresh = instance.module.refresh();
  const stopped = instance.signOut();
  await expect(refresh).rejects.toThrow('refresh failed');
  await stopped;
  expect(existsSync(root)).toBe(false);
});
it('finishes a marked removal after losing sign-in and with a damaged database', async () => {
  const { deps, root, person, leave } = account();
  const instance = composeLibrary(deps);
  const close = vi.spyOn(instance.module, 'close').mockReturnValueOnce(new Promise<void>(() => {}));
  void instance.signOut();
  close.mockRestore();
  await instance.module.close();
  leave();
  writeFileSync(join(root, 'library.sqlite'), 'damaged');
  await finishLibraryRemovals(deps.directory, deps.homes);
  expect(existsSync(root)).toBe(false);
  await removeLibraryCopy(deps.directory, person, deps.homes);
});
it('allows a linked data folder but refuses a link below it', async () => {
  const { deps, root, person } = account();
  const link = join(testTempDir('parent-'), 'data');
  symlinkSync(deps.directory, link, 'junction');
  await composeLibrary({ ...deps, directory: link }).signOut();
  expect(existsSync(root)).toBe(false);
  const other = testTempDir('separate-');
  writeFileSync(join(other, 'mirror.key'), 'keep');
  symlinkSync(other, root, 'junction');
  await expect(removeLibraryCopy(link, person, deps.homes)).rejects.toThrow();
  expect(readFileSync(join(other, 'mirror.key'), 'utf8')).toBe('keep');
});

it('still erases the copy when the removal marker cannot be written', async () => {
  const { deps, root } = account();
  const instance = composeLibrary(deps);
  mkdirSync(`${root}.remove`);
  await expect(instance.signOut()).rejects.toThrow();
  expect(existsSync(root)).toBe(false);
  await expect(finishLibraryRemovals(deps.directory, deps.homes)).rejects.toThrow();
  await finishLibraryRemovals(deps.directory, deps.homes);
});
it.each(['link', 'wrong person'])(
  'rejects a marker with %s without touching the account',
  async (mode) => {
    const { deps, root, person } = account();
    await composeLibrary(deps).module.close();
    const file = join(deps.directory, 'outside');
    writeFileSync(file, person);
    if (mode === 'link') symlinkSync(file, `${root}.remove`, 'file');
    else writeFileSync(`${root}.remove`, randomUUID());
    await expect(finishLibraryRemovals(deps.directory, deps.homes)).rejects.toThrow();
    expect(existsSync(join(root, 'mirror.key'))).toBe(true);
  },
);
it('isolates a linked apply folder without following it or blocking sign-in', async () => {
  const { deps, root, person } = account();
  await composeLibrary(deps).module.close();
  const outside = testTempDir('outside-');
  writeFileSync(join(outside, 'personal'), 'keep');
  symlinkSync(outside, join(root, 'apply'), 'junction');
  writeFileSync(`${root}.remove`, person);
  await expect(finishLibraryRemovals(deps.directory, deps.homes)).rejects.toThrow();
  await composeLibrary(deps).module.close();
  expect(existsSync(join(root, 'apply'))).toBe(false);
  expect(readFileSync(join(outside, 'personal'), 'utf8')).toBe('keep');
});
it('reports and purges a journal isolated just before a crash', async () => {
  const { deps, root, person } = account();
  await composeLibrary(deps).module.close();
  const aside = join(deps.directory, 'library', `settings-${randomUUID()}`);
  mkdirSync(aside);
  writeFileSync(join(aside, 'materialization.json'), 'shared');
  writeFileSync(`${root}.remove`, person);
  await expect(finishLibraryRemovals(deps.directory, deps.homes)).rejects.toThrow();
  expect(existsSync(aside)).toBe(false);
  await finishLibraryRemovals(deps.directory, deps.homes);
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'opens a fresh copy while the old folder is locked and later removes only the old copy',
  async () => {
    const { deps, root } = account();
    const old = composeLibrary(deps);
    const parent = join(deps.directory, 'library');
    chmodSync(root, 0o500);
    try {
      await expect(old.signOut()).rejects.toThrow();
      await expect(finishLibraryRemovals(deps.directory, deps.homes)).rejects.toThrow();
      const fresh = composeLibrary(deps);
      await fresh.module.close();
    } finally {
      chmodSync(root, 0o700);
    }
    await finishLibraryRemovals(deps.directory, deps.homes);
    expect(existsSync(root)).toBe(false);
    const [name] = readdirSync(parent);
    const key = readFileSync(join(parent, name, 'mirror.key'));
    const resumed = composeLibrary(deps);
    expect(readdirSync(parent)).toEqual([name]);
    expect(readFileSync(join(parent, name, 'mirror.key'))).toEqual(key);
    await resumed.signOut();
    expect(readdirSync(parent)).toEqual([]);
  },
);

it('keeps a replacement on a late removal and skips marked replacements and other accounts', async () => {
  const { deps, person, root, other } = account();
  await composeLibrary(deps).module.close();
  writeFileSync(`${root}.remove`, person);
  const marked = `${root}-${'a'.repeat(32)}`;
  mkdirSync(marked);
  writeFileSync(`${marked}.remove`, person);
  const foreign = `${other}-${'b'.repeat(32)}`;
  mkdirSync(foreign);
  const fresh = composeLibrary(deps);
  await fresh.module.close();
  expect(existsSync(join(marked, 'mirror.key'))).toBe(false);
  expect(existsSync(join(foreign, 'mirror.key'))).toBe(false);
  const parent = join(deps.directory, 'library');
  const replacement = readdirSync(parent).find(
    (x) => x.length === 97 && existsSync(join(parent, x, 'mirror.key')),
  );
  if (!replacement) throw Error('Missing replacement.');
  const key = readFileSync(join(parent, replacement, 'mirror.key'));
  await removeLibraryCopy(deps.directory, person, deps.homes);
  expect(existsSync(root)).toBe(false);
  expect(existsSync(marked)).toBe(false);
  expect(readFileSync(join(parent, replacement, 'mirror.key'))).toEqual(key);
});

it('reports a misplaced folder once without deleting its contents', async () => {
  const { deps, root } = account();
  await composeLibrary(deps).module.close();
  mkdirSync(`${root}.remove`);
  writeFileSync(join(`${root}.remove`, 'keep'), 'personal');
  await expect(finishLibraryRemovals(deps.directory, deps.homes)).rejects.toThrow();
  await finishLibraryRemovals(deps.directory, deps.homes);
  expect(existsSync(`${root}.remove`)).toBe(false);
  const parent = join(deps.directory, 'library');
  expect(readdirSync(parent).some((name) => existsSync(join(parent, name, 'keep')))).toBe(true);
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'warns and never reopens the old copy when both marking and removal were blocked',
  async () => {
    const { deps, root } = account();
    const old = composeLibrary(deps);
    const key = readFileSync(join(root, 'mirror.key'));
    const parent = join(deps.directory, 'library');
    chmodSync(root, 0o500);
    chmodSync(parent, 0o500);
    try {
      await expect(old.signOut()).rejects.toThrow();
    } finally {
      chmodSync(parent, 0o700);
      chmodSync(root, 0o700);
    }
    await expect(finishLibraryRemovals(deps.directory, deps.homes)).rejects.toThrow();
    await finishLibraryRemovals(deps.directory, deps.homes);
    const fresh = composeLibrary(deps);
    try {
      expect(readFileSync(join(root, 'mirror.key'))).not.toEqual(key);
    } finally {
      await fresh.module.close();
    }
  },
);

it('ignores a late retry after the original marker and copy have already gone', async () => {
  const { deps, root, person } = account();
  await composeLibrary(deps).signOut();
  const fresh = composeLibrary(deps);
  try {
    const key = readFileSync(join(root, 'mirror.key'));
    await removeLibraryCopy(deps.directory, person, deps.homes);
    expect(readFileSync(join(root, 'mirror.key'))).toEqual(key);
  } finally {
    await fresh.module.close();
  }
});
