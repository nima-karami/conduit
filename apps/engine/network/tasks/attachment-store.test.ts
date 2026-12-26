import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ATTACHMENT_PART_BYTES,
  type AttachmentManifest,
} from '@conduit/protocol/network/message-attachments';
import { expect, it, onTestFinished } from 'vitest';
import { type AttachmentGroup, createAttachmentStore } from './attachment-store';

const now = 10_000_000;
const group = (): AttachmentGroup => ({
  sender: randomUUID(),
  person: randomUUID(),
  from: 'agent',
  recipient: 'worker',
  message: randomUUID(),
  expiresAt: now + 60_000,
});

function example() {
  const data = Buffer.alloc(ATTACHMENT_PART_BYTES + 23, 65);
  const file = randomUUID();
  const manifest: AttachmentManifest = [
    {
      id: file,
      name: 'note.txt',
      size: data.length,
      parts: 2,
      sha256: createHash('sha256').update(data).digest('hex'),
    },
  ];
  const first = { file, index: 0, bytes: data.subarray(0, ATTACHMENT_PART_BYTES) };
  const last = { file, index: 1, bytes: data.subarray(ATTACHMENT_PART_BYTES) };
  return { data, manifest, first, last };
}

it('waits for a missing part, takes an out-of-order part, and ignores a repeated part', async () => {
  using db = new DatabaseSync(':memory:');
  const store = createAttachmentStore(db, () => now);
  const ref = group();
  const { data, manifest, first, last } = example();
  expect(await store.append(ref, last)).toBe('stored');
  expect(await store.append(ref, last)).toBe('stored');
  expect(store.assemble(ref, manifest)).toEqual({ status: 'waiting' });
  expect(await store.append(ref, first)).toBe('stored');
  expect(store.assemble(ref, manifest)).toEqual({
    status: 'ready',
    files: [{ name: 'note.txt', bytes: data }],
  });
});

it('continues from the receiver’s private storage after a restart', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'conduit-attachment-parts-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'activity.sqlite');
  const ref = group();
  const { manifest, first, last } = example();
  {
    using db = new DatabaseSync(path);
    expect(await createAttachmentStore(db, () => now).append(ref, first)).toBe('stored');
  }
  using db = new DatabaseSync(path);
  const restored = createAttachmentStore(db, () => now);
  expect(restored.assemble(ref, manifest)).toEqual({ status: 'waiting' });
  expect(await restored.append(ref, last)).toBe('stored');
  expect(restored.assemble(ref, manifest)).toMatchObject({ status: 'ready' });
});

it('discards all parts of a message with a bad hash', async () => {
  using db = new DatabaseSync(':memory:');
  const store = createAttachmentStore(db, () => now);
  const ref = group();
  const { manifest, first, last } = example();
  await store.append(ref, first);
  await store.append(ref, last);
  const wrong = [{ ...manifest[0], sha256: '0'.repeat(64) }];
  expect(store.assemble(ref, wrong)).toEqual({ status: 'refused' });
  expect(await store.append(ref, last)).toBe('refused');
  expect(db.prepare('SELECT count(*) AS n FROM message_attachment_parts').get()?.n).toBe(0);
});

it('deletes waiting parts when their sender loses access or the message expires', async () => {
  using db = new DatabaseSync(':memory:');
  let time = now;
  const store = createAttachmentStore(db, () => time);
  const refused = group(),
    expired = group(),
    active = { ...group(), expiresAt: now + 120_000 };
  const { manifest, first, last } = example();
  for (const row of [refused, expired, active])
    expect(await store.append(row, first)).toBe('stored');
  store.discardWhen((row) => row.sender === refused.sender);
  time = now + 60_000;
  store.expire();
  expect(store.assemble(refused, manifest)).toEqual({ status: 'refused' });
  expect(await store.append(expired, last)).toBe('refused');
  expect(await store.append(active, last)).toBe('stored');
  expect(store.assemble(active, manifest)).toMatchObject({ status: 'ready' });
  store.finish(active);
  expect(db.prepare('SELECT count(*) AS n FROM message_attachment_parts').get()?.n).toBe(0);
});

it('bounds a message and all queued parts from one sending machine', async () => {
  using db = new DatabaseSync(':memory:');
  const store = createAttachmentStore(db, () => now);
  const source = group();
  const bytes = Buffer.alloc(ATTACHMENT_PART_BYTES, 12);
  const file = randomUUID();
  for (let i = 0; i < 4; i++) {
    const ref = { ...source, message: randomUUID() };
    for (let index = 0; index < 20; index++)
      expect(await store.append(ref, { file, index, bytes })).toBe('stored');
    expect(await store.append(ref, { file, index: 0, bytes })).toBe('stored');
    expect(await store.append(ref, { file: randomUUID(), index: 0, bytes })).toBe('limit');
  }
  expect(await store.append(source, { file, index: 0, bytes })).toBe('limit');
  expect(await store.append(group(), { file, index: 0, bytes })).toBe('stored');
});

const diskFloor = 2n * 1024n ** 3n;

it('rejects a declared attachment that would leave less than 2 GiB and saves no parts', async () => {
  using db = new DatabaseSync(':memory:');
  let free = diskFloor;
  const store = createAttachmentStore(db, () => now, { available: async () => free });
  const ref = group();
  const { data, first, manifest } = example();
  expect(await store.append(ref, { ...first, totalBytes: data.length })).toBe('disk_full');
  free += BigInt(data.length) * 3n;
  expect(await store.append(ref, { ...first, totalBytes: data.length })).toBe('disk_full');
  expect(await store.assemble(ref, manifest)).toEqual({ status: 'disk_full' });
  expect(db.prepare('SELECT count(*) AS n FROM message_attachment_parts').get()?.n).toBe(0);
});

it('allows a reservation exactly at the floor and checks free disk again on the next write', async () => {
  using db = new DatabaseSync(':memory:');
  const { data, first, last } = example();
  let free = diskFloor + BigInt(data.length);
  const store = createAttachmentStore(db, () => now, { available: async () => free });
  const ref = group();
  expect(await store.append(ref, { ...first, totalBytes: data.length })).toBe('stored');
  free = diskFloor + BigInt(last.bytes.length) - 1n;
  expect(await store.append(ref, { ...last, totalBytes: data.length })).toBe('disk_full');
  expect(db.prepare('SELECT count(*) AS n FROM message_attachment_parts').get()?.n).toBe(0);
});

it('allows only one of two concurrent declarations that cannot both fit', async () => {
  using db = new DatabaseSync(':memory:');
  const { data, first } = example();
  const size = data.length;
  const free = diskFloor + BigInt(size);
  const store = createAttachmentStore(db, () => now, { available: async () => free });
  const secondReceiver = createAttachmentStore(db, () => now, { available: async () => free });
  const a = group();
  const b = group();
  expect(
    await Promise.all([
      store.append(a, { ...first, totalBytes: size }),
      secondReceiver.append(b, { ...first, totalBytes: size }),
    ]),
  ).toEqual(['stored', 'disk_full']);
  store.discard(a);
  expect(await store.append(group(), { ...first, totalBytes: size })).toBe('stored');
});

it('shares a rolling byte allowance across a person’s devices and agents after restart', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'conduit-attachment-quota-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'previous.sqlite');
  const owner = 'owner';
  const guest = 'guest';
  const options = { owner, dailyLimit: 10, available: async () => diskFloor + 100n };
  const first = { ...group(), person: guest, expiresAt: now + 2 * 86_400_000 };
  const attachment = { file: randomUUID(), index: 0, bytes: Buffer.alloc(6), totalBytes: 6 };
  const record = { ...attachment, bytes: Buffer.alloc(5), totalBytes: 5 };
  let time = now;
  {
    using db = new DatabaseSync(path);
    db.exec(`CREATE TABLE message_attachment_groups (
      sender TEXT, message TEXT, person TEXT NOT NULL, source TEXT NOT NULL,
      recipient TEXT NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL,
      PRIMARY KEY (sender, message)
    ) STRICT;
    CREATE TABLE message_attachment_parts (
      sender TEXT, message TEXT, file TEXT, part INTEGER, bytes BLOB NOT NULL,
      PRIMARY KEY (sender, message, file, part),
      FOREIGN KEY (sender, message) REFERENCES message_attachment_groups(sender, message) ON DELETE CASCADE
    ) STRICT;`);
    const store = createAttachmentStore(db, () => time, options);
    expect(await store.append(first, attachment)).toBe('stored');
    expect(await store.append(first, attachment)).toBe('stored');
    store.finish(first);
  }
  using db = new DatabaseSync(path);
  const store = createAttachmentStore(db, () => time, options);
  const anotherDevice = {
    ...group(),
    person: guest,
    from: 'another-agent',
    expiresAt: first.expiresAt,
  };
  expect(await store.append(anotherDevice, record)).toBe('daily_limit');
  expect(await store.append({ ...group(), person: 'another-person' }, record)).toBe('stored');
  for (let i = 0; i < 3; i++) {
    const myAgent = { ...group(), person: owner };
    expect(await store.append(myAgent, attachment)).toBe('stored');
    store.finish(myAgent);
  }
  time += 86_400_000;
  expect(await store.append({ ...anotherDevice, message: randomUUID() }, record)).toBe('stored');
});

it('releases refused reserves and clamps a clock setback to a day from the new time', async () => {
  using db = new DatabaseSync(':memory:');
  let time = now + 6 * 3_600_000;
  const options = { owner: 'owner', dailyLimit: 10, available: async () => diskFloor + 100n };
  const store = createAttachmentStore(db, () => time, options);
  const from = { ...group(), expiresAt: time + 2 * 86_400_000 };
  const send = (ref: AttachmentGroup) =>
    store.append(ref, {
      file: randomUUID(),
      index: 0,
      bytes: Buffer.alloc(8),
      totalBytes: 8,
    });
  expect(await send(from)).toBe('stored');
  const next = { ...from, message: randomUUID() };
  expect(await send(next)).toBe('daily_limit');
  store.discard(from);
  const delivered = { ...from, message: randomUUID() };
  expect(await send(delivered)).toBe('stored');
  store.finish(delivered);
  time -= 6 * 3_600_000;
  expect(await send({ ...from, message: randomUUID() })).toBe('daily_limit');
  time += 86_400_000;
  expect(await send({ ...from, message: randomUUID() })).toBe('stored');
});

it('refuses an unreadable disk and checks the final message copy before delivery', async () => {
  using db = new DatabaseSync(':memory:');
  const { data, first, last, manifest } = example();
  let free = diskFloor + BigInt(data.length);
  let unreadable = true;
  const store = createAttachmentStore(db, () => now, {
    available: async () => {
      if (unreadable) throw Error('disk capacity unavailable');
      return free;
    },
  });
  expect(await store.append(group(), { ...first, totalBytes: data.length })).toBe('disk_full');
  unreadable = false;
  const ref = group();
  expect(await store.append(ref, { ...first, totalBytes: data.length })).toBe('stored');
  expect(await store.append(ref, { ...last, totalBytes: data.length })).toBe('stored');
  const ready = store.assemble(ref, manifest);
  expect(ready.status).toBe('ready');
  if (ready.status !== 'ready') throw Error('expected complete attachment');
  free -= 1n;
  expect(await store.reserveDelivery(ref, ready.files)).toBe('disk_full');
  expect(db.prepare('SELECT count(*) AS n FROM message_attachment_parts').get()?.n).toBe(0);
});

it('does not let two devices spend the same daily byte allowance', async () => {
  using db = new DatabaseSync(':memory:');
  const options = { owner: 'owner', dailyLimit: 10, available: async () => diskFloor + 100n };
  const a = createAttachmentStore(db, () => now, options);
  const b = createAttachmentStore(db, () => now, options);
  const left = { ...group(), person: 'guest' };
  const right = { ...group(), person: 'guest' };
  const part = { file: randomUUID(), index: 0, bytes: Buffer.alloc(6), totalBytes: 6 };
  expect(await Promise.all([a.append(left, part), b.append(right, part)])).toEqual([
    'stored',
    'daily_limit',
  ]);
});
