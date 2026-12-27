import fs, { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { createReview } from './git/review';
import { createHost } from './host';
import { hostDeps } from './host-deps.fake';
import { made, type Outgoing } from './outbox';

const note = {
  id: 'note',
  path: 'app.ts',
  side: 'new',
  line: 1,
  anchor: 'a',
  snippet: '',
  body: 'Original note',
  createdAt: '2026-12-01T00:00:00Z',
};

it('delivers saved notes to windows that loaded that root, even after they load another', async () => {
  const userData = testTempDir('review-windows-');
  const first = join(userData, 'first');
  const second = join(userData, 'second');
  mkdirSync(first);
  mkdirSync(second);
  const host = createHost({
    ...hostDeps(userData),
    access: null,
    machine: () => null,
    sessions: { all: () => ['s'], roots: () => [first, second], space: () => null },
  });
  const heard: Outgoing[] = [];
  const unread: Outgoing[] = [];
  const writer = host.open('local', async () => {});
  const reader = host.open('local', async (message) => {
    const ready = made(message);
    if (ready) heard.push(ready);
  });
  const other = host.open('local', async (message) => {
    const ready = made(message);
    if (ready) unread.push(ready);
  });
  try {
    await reader.post({ type: 'review:loadNotes', root: first });
    await reader.post({ type: 'review:loadNotes', root: second });
    await other.post({ type: 'review:loadNotes', root: second });
    await Promise.all([reader.sent(), other.sent()]);
    heard.length = 0;
    unread.length = 0;

    await writer.post({ type: 'review:setNotes', root: first, patch: { op: 'add', note } });
    await Promise.all([reader.sent(), other.sent()]);
    expect(heard).toContainEqual(expect.objectContaining({ type: 'review:notes', notes: [note] }));
    expect(unread).not.toContainEqual(expect.objectContaining({ type: 'review:notes' }));
  } finally {
    writer.close();
    reader.close();
    other.close();
    host.close();
  }
});

it('replies once per delivery by request id and preserves a newer edit from another window', async () => {
  const userData = testTempDir('review-replies-');
  const root = join(userData, 'repo');
  mkdirSync(root);
  const host = createHost({
    ...hostDeps(userData),
    access: null,
    machine: () => null,
    sessions: { all: () => ['s'], roots: () => [root], space: () => null },
  });
  const heard: Outgoing[] = [];
  const first = host.open('local', async (message) => {
    const ready = made(message);
    if (ready) heard.push(ready);
  });
  const second = host.open('local', async () => {});
  const send = async (requestId: number, body: string, baseBody: string) => {
    await first.post({
      type: 'review:setNotes',
      requestId,
      root,
      baseBody,
      patch: { op: 'edit', id: note.id, body },
    });
    await first.sent();
    return heard.at(-1);
  };
  try {
    await first.post({ type: 'review:setNotes', root, patch: { op: 'add', note } });
    expect(await send(70, 'First change', note.body)).toMatchObject({
      type: 'review:writeResult',
      requestId: 70,
      status: 'saved',
    });
    await second.post({
      type: 'review:setNotes',
      requestId: 71,
      root,
      baseBody: 'First change',
      patch: { op: 'edit', id: note.id, body: 'Second change' },
    });
    expect(await send(70, 'First change', note.body)).toMatchObject({
      requestId: 70,
      status: 'saved',
    });
    expect(await send(72, 'First change', note.body)).toMatchObject({
      requestId: 72,
      status: 'changed',
    });
    const file = join(root, '.conduit', 'review-notes.json');
    expect(readFileSync(file, 'utf8')).toContain('Second change');
    await second.post({
      type: 'review:setNotes',
      requestId: 73,
      root,
      patch: { op: 'delete', id: note.id },
    });
    expect(await send(74, 'Missed edit', 'Second change')).toMatchObject({
      requestId: 74,
      status: 'gone',
    });
  } finally {
    first.close();
    second.close();
    host.close();
  }
});

it('saves no notes into a folder that became a link meanwhile', async () => {
  const userData = testTempDir('review-swapped-');
  const [root, away] = ['repo', 'away'].map((name) => join(fs.realpathSync(userData), name));
  mkdirSync(root);
  mkdirSync(away);
  const host = createHost({
    ...hostDeps(userData),
    access: null,
    machine: () => null,
    sessions: { all: () => ['s'], roots: () => [root], space: () => null },
  });
  const writer = host.open('local', async () => {});
  const make = fs.mkdirSync;
  const spy = vi.spyOn(fs, 'mkdirSync').mockImplementation(((folder: string, how: object) => {
    make(folder, how);
    if (folder !== join(root, '.conduit')) return;
    fs.rmdirSync(folder);
    fs.symlinkSync(away, folder, 'junction');
  }) as typeof make);
  try {
    await writer.post({ type: 'review:setNotes', root, patch: { op: 'add', note } });
    expect(spy).toHaveBeenCalledWith(join(root, '.conduit'), { recursive: true });
    expect(fs.readdirSync(away)).toEqual([]);
  } finally {
    spy.mockRestore();
    writer.close();
    host.close();
  }
});

it.each(['add', 'delete'] as const)(
  'changes no notes of another folder in the project: %s',
  async (op) => {
    const userData = testTempDir('review-inside-');
    const root = join(fs.realpathSync(userData), 'repo');
    const [notes, other] = ['.conduit', 'other'].map((name) => join(root, name));
    for (const folder of [root, other]) mkdirSync(folder);
    const theirs = join(other, 'review-notes.json');
    fs.writeFileSync(theirs, 'theirs');
    const host = createHost({
      ...hostDeps(userData),
      access: null,
      machine: () => null,
      sessions: { all: () => ['s'], roots: () => [root], space: () => null },
    });
    const writer = host.open('local', async () => {});
    const post = (patch: object) =>
      writer.post({ type: 'review:setNotes', root, patch } as Parameters<typeof writer.post>[0]);
    const parse = JSON.parse;
    try {
      await post({ op: 'add', note });
      expect(readFileSync(join(notes, 'review-notes.json'), 'utf8')).toContain('Original note');
      let changed = false;
      // The notes are read after the check and before the change.
      vi.spyOn(JSON, 'parse').mockImplementation((text, ...rest) => {
        if (!changed && `${text}`.includes('Original note')) {
          changed = true;
          fs.renameSync(notes, `${notes}-before`);
          fs.symlinkSync(other, notes, 'junction');
        }
        return parse(text, ...rest);
      });
      await post(op === 'add' ? { op, note: { ...note, id: 'second' } } : { op, id: note.id });
      expect(changed).toBe(true);
      expect(readFileSync(theirs, 'utf8')).toBe('theirs');
    } finally {
      vi.restoreAllMocks();
      writer.close();
      host.close();
    }
  },
);

it.skipIf(process.platform === 'win32')('deletes notes that are a link as a link', async () => {
  const userData = testTempDir('review-link-');
  const root = join(fs.realpathSync(userData), 'repo');
  const [kept, notes] = [join(root, 'kept.json'), join(root, '.conduit', 'review-notes.json')];
  mkdirSync(join(root, '.conduit'), { recursive: true });
  fs.writeFileSync(kept, JSON.stringify({ version: 1, notes: [] }));
  fs.symlinkSync(kept, notes);
  const host = createHost({
    ...hostDeps(userData),
    access: null,
    machine: () => null,
    sessions: { all: () => ['s'], roots: () => [root], space: () => null },
  });
  const writer = host.open('local', async () => {});
  try {
    await writer.post({ type: 'review:setNotes', root, patch: { op: 'add', note } });
    expect(readFileSync(kept, 'utf8')).toContain('Original note');
    await writer.post({ type: 'review:setNotes', root, patch: { op: 'delete', id: note.id } });
    expect(fs.existsSync(kept)).toBe(true);
    expect(fs.lstatSync(notes, { throwIfNoEntry: false })).toBeUndefined();
    await writer.post({ type: 'review:setNotes', root, patch: { op: 'add', note } });
    expect(readFileSync(notes, 'utf8')).toContain('Original note');
  } finally {
    writer.close();
    host.close();
  }
});

it.skipIf(process.platform === 'win32').each([
  ['the owner', '../away'],
  ['a guest', '.git'],
])('keeps notes only in a folder that is allowed: %s, %s', async (who, folder) => {
  const userData = testTempDir('review-folder-');
  const root = join(fs.realpathSync(userData), 'repo');
  const [kept, entry] = [join(root, 'kept.json'), join(root, folder, 'review-notes.json')];
  for (const made of [root, join(root, folder)]) mkdirSync(made);
  const before = JSON.stringify({ version: 1, notes: [note] });
  fs.writeFileSync(kept, before);
  fs.symlinkSync(kept, entry);
  fs.symlinkSync(join(root, folder), join(root, '.conduit'));
  const guest = who === 'a guest';
  const session = {
    id: 's',
    name: 's',
    agentId: 'claude',
    home: root,
    roots: [],
    status: 'running',
    createdAt: 1,
    lastActiveAt: 1,
    attentionReason: null,
    completions: 0,
    lastLine: '',
    runtime: { generation: 1, spawn: 'live', reportedStatus: null, lastSize: null },
  };
  const host = createHost({
    ...hostDeps(userData),
    access: guest
      ? {
          decide: () => ({ ok: true, files: 'filtered' }),
          apply: async () => ({ ok: true }),
          onChanged: () => () => {},
        }
      : null,
    machine: () => (guest ? 'm' : null),
    sessions: { all: () => ['s'], roots: () => [root], space: () => null },
    shown: {
      read: () => ({ sessions: [session], agents: [], projects: [] }),
      onChanged: () => () => {},
    },
  } as unknown as Parameters<typeof createHost>[0]);
  const said: Outgoing[] = [];
  const writer = host.open(
    guest ? ({ person: 'ben', device: 'p', via: 'client' } as never) : 'local',
    async (message) => {
      const ready = made(message);
      if (ready) said.push(ready);
    },
  );
  try {
    const patch = { op: 'delete' as const, id: note.id };
    await writer.post(
      { type: 'review:setNotes', requestId: 1, root, patch },
      guest ? 'filtered' : undefined,
    );
    await writer.sent();
    expect(said).toContainEqual(
      expect.objectContaining({ type: 'review:writeResult', status: 'refused' }),
    );
    expect(fs.lstatSync(entry).isSymbolicLink()).toBe(true);
    expect(readFileSync(kept, 'utf8')).toBe(before);
  } finally {
    writer.close();
    host.close();
  }
});

it.skipIf(process.platform === 'win32')(
  'keeps the notes of a repository of your own in its folder too',
  () => {
    const root = join(fs.realpathSync(testTempDir('review-own-')), 'repo');
    const [kept, away] = [join(root, 'kept.json'), `${root}-away`];
    for (const folder of [root, away]) mkdirSync(folder);
    fs.writeFileSync(kept, JSON.stringify({ version: 1, notes: [note] }));
    fs.symlinkSync(kept, join(away, 'review-notes.json'));
    fs.symlinkSync(away, join(root, '.conduit'));
    const emit = vi.fn();
    const review = createReview({
      owner: true,
      // The session is in a folder below the repository.
      roots: () => [join(root, 'app')],
      allow: () => true,
      ownerRepo: () => true,
      reviewClient: 'local',
      userData: away,
      emit,
    } as unknown as Parameters<typeof createReview>[0]);
    const patch = { op: 'delete' as const, id: note.id };
    review.post({ type: 'review:setNotes', requestId: 1, root, patch });
    review.close();
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ status: 'refused' }));
    expect(fs.readdirSync(away)).toEqual(['review-notes.json']);
  },
);
