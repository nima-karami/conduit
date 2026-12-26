import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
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
