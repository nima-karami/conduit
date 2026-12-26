import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MachineEntry } from '@conduit/protocol/network/directory';
import { expect, it, onTestFinished } from 'vitest';
import { createLinksReplaced } from '../workbench/config/links-replaced';
import { migrateLinks } from './link-migration';

const laptop = {
  linkId: 'l-a',
  machineId: 'm-00000001',
  name: 'Laptop',
  trust: 'own',
  addresses: [],
  capabilities: { messaging: true, monitor: true, drive: false },
  serverKey: 'old-key',
  createdAt: new Date().toISOString(),
  ownerKey: null,
  ownerTransfer: null,
  transport: 'ssh',
  fingerprint: '',
  cert: '',
  ssh: { target: 'private-target', node: '/usr/bin/node', mainJs: '/m.js', userData: '/u' },
  machine: {
    os: 'linux',
    arch: 'x64',
    version: '1',
    mode: 'full',
    agents: [],
    enabled: true,
    survivesLogout: true,
  },
};
const sam = { machineId: 'm-aabbccdd', name: 'Sam', serverKey: 'guest-key' };
const entry = {
  machineId: laptop.machineId,
  addresses: ['Sam@m-00000001'],
  enqueuedAt: 42,
  state: 'sent',
  message: {
    messageId: 'one',
    threadId: 'thread',
    from: 'Me',
    to: ['Sam'],
    subject: 'Re',
    kind: 'inform',
    priority: 'normal',
    sentAt: new Date().toISOString(),
    body: 'Please review',
    attachments: [],
  },
};
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'replaced-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string) => join(dir, name);
  const write = (name: string, value: unknown) => writeFileSync(file(name), JSON.stringify(value));
  const notice = file('links-replaced.json');
  const store = createLinksReplaced(notice);
  const run = () => migrateLinks(dir);
  return { file, write, notice, store, run };
}
const machine = (
  overrides: Partial<Extract<MachineEntry, { online: boolean }>> = {},
): MachineEntry => ({
  id: randomUUID(),
  owner: randomUUID(),
  access: 'owner',
  form: 'full',
  name: 'Laptop',
  system: 'linux',
  version: '1',
  online: true,
  lastSeen: 10,
  remoteAccess: true,
  agents: [],
  ...overrides,
});
it('writes the notice once with pending deliveries, without keys or transport details', () => {
  const { write, run, store, notice, file } = setup();
  write('links.json', { version: 3, links: [laptop], tombstones: [] });
  write('guest-links.json', { version: 3, links: [sam], tombstones: [] });
  write('outbox.json', { version: 2, entries: [entry] });
  run();
  expect(store.get(null)).toEqual({
    ok: true,
    value: {
      machines: [{ id: laptop.machineId, name: 'Laptop', system: 'linux' }],
      people: [{ id: 'guest:m-aabbccdd', name: 'Sam' }],
      undelivered: [{ to: 'Sam@m-00000001', text: 'Please review', subject: 'Re' }],
      rules: [],
      unreadable: [],
    },
  });
  expect(readFileSync(notice, 'utf8')).not.toMatch(/old-key|private-target|guest-key/);
  for (const name of ['links.json', 'guest-links.json', 'outbox.json'])
    expect(existsSync(file(name))).toBe(false);
  store.dismiss(null, null);
  run();
  expect(store.get(null)).toEqual({ ok: true, value: null });
});
it('leaves malformed, newer and oversized records in place even after dismissal', () => {
  const { write, run, store, file } = setup();
  write('links.json', { version: 999, links: [laptop], tombstones: [] });
  writeFileSync(file('guest-links.json'), '{');
  write('outbox.json', {
    version: 2,
    entries: [{ ...entry, message: { ...entry.message, body: 'x'.repeat(65537) } }],
  });
  run();
  expect(store.get(null)).toMatchObject({
    value: { unreadable: ['links.json', 'guest-links.json', 'outbox.json'] },
  });
  store.dismiss(null, null);
  run();
  expect(store.get(null)).toEqual({ ok: true, value: null });
  for (const name of ['links.json', 'guest-links.json', 'outbox.json'])
    expect(existsSync(file(name))).toBe(true);
});
it('never removes data when the notice cannot be saved', () => {
  const { write, run, file, notice } = setup();
  write('links.json', { version: 3, links: [laptop], tombstones: [] });
  mkdirSync(notice);
  expect(run).toThrow();
  expect(existsSync(file('links.json'))).toBe(true);
  expect(existsSync(file('links-migration.json'))).toBe(false);
});
it('resumes cleanup without deleting changed inputs', () => {
  const { write, run, file } = setup();
  const old = JSON.stringify({ version: 3, links: [], tombstones: [] });
  const hash = createHash('sha256').update(old).digest('hex');
  write('links-migration.json', {
    version: 1,
    notice: null,
    remaining: ['links.json', 'guest-links.json', 'outbox.json'].map((file) => ({ file, hash })),
  });
  writeFileSync(file('links.json'), old);
  writeFileSync(file('guest-links.json'), 'changed');
  run();
  expect(existsSync(file('links.json'))).toBe(false);
  expect(readFileSync(file('guest-links.json'), 'utf8')).toBe('changed');
});
it('only dismisses an unambiguous, connected machine of the owner', () => {
  const { write, run, store } = setup();
  write('links.json', { version: 3, links: [laptop], tombstones: [] });
  run();
  const local = randomUUID();
  for (const rows of [
    [machine({ id: local })],
    [machine({ access: 'view' })],
    [machine({ online: false })],
    [machine({ system: 'win32' })],
    [machine(), machine()],
  ]) {
    expect(store.connected(null, local, rows)).toBe(true);
  }
  expect(store.connected(null, local, [machine()])).toBe(false);
  expect(store.get(null)).toEqual({ ok: true, value: null });
});

it('finishes version-one cleanup even after the owner dismissed the notice', () => {
  const { notice, write, file, run } = setup();
  const original = JSON.stringify({ version: 3, links: [laptop], tombstones: [] });
  writeFileSync(file('links.json'), original);
  run();
  const saved = readFileSync(notice);
  writeFileSync(file('links.json'), original);
  write('links-migration.json', {
    version: 1,
    notice: createHash('sha256').update(saved).digest('hex'),
    remaining: [{ file: 'links.json', hash: createHash('sha256').update(original).digest('hex') }],
  });
  rmSync(notice);
  run();
  expect(existsSync(notice)).toBe(false);
  expect(existsSync(file('links.json'))).toBe(false);
});

const own = { version: 3, links: [laptop], tombstones: [] };
const empty = { machines: [], people: [], rules: [], unreadable: [], undelivered: [] };
it.each(['', '{'])('rebuilds a broken record (%j) and keeps existing notice rows', (raw) => {
  const { run, write, file, store } = setup();
  write('links-replaced.json', { ...empty, rules: ['saved'] });
  write('links.json', own);
  writeFileSync(file('links-migration.json'), raw);
  run();
  expect(store.get(null)).toMatchObject({
    value: { machines: [{ name: 'Laptop' }], rules: ['saved'] },
  });
  expect(existsSync(file('links.json'))).toBe(false);
});
it('migrates files created after downgrade without bringing back dismissed rows', () => {
  const { run, write, store, file } = setup();
  write('links.json', own);
  run();
  store.dismiss(null, null);
  write('links.json', { ...own, links: [{ ...laptop, name: 'Second' }] });
  write('outbox.json', { version: 2, entries: [entry] });
  run();
  expect(store.get(null)).toMatchObject({
    value: { machines: [{ name: 'Second' }], undelivered: [{ text: 'Please review' }] },
  });
  expect(existsSync(file('outbox.json'))).toBe(false);
});
it('shows bounded subject, recipients and attachment basenames without paths or bytes', () => {
  const { run, write, store, notice } = setup();
  const addresses = Array.from({ length: 12 }, (_, i) => `Long recipient ${i}@m-00000001`);
  write('outbox.json', {
    version: 2,
    entries: [
      {
        ...entry,
        addresses,
        message: {
          ...entry.message,
          body: '',
          subject: 'Subject'.repeat(50),
          attachments: ['/private/a.txt', 'C:\\private\\b.txt'].map((name) => ({
            name,
            mime: 'text/plain',
            data: 'secret',
          })),
        },
      },
    ],
  });
  run();
  const result = store.get(null);
  if (!result.ok || !result.value) throw Error('Missing notice');
  const [first] = result.value.undelivered;
  expect(first.attachmentNames).toEqual(['a.txt', 'b.txt']);
  expect(first.to.length).toBeLessThanOrEqual(200);
  expect(first.to).toContain('…');
  expect(first.subject).toMatch(/^Subject.*…$/);
  expect(first.subject?.length).toBeLessThanOrEqual(200);
  expect(readFileSync(notice, 'utf8')).not.toMatch(/private|secret/);
});
it('still opens notices without subject and attachment names', () => {
  const { write, store } = setup();
  const previous = { ...empty, undelivered: [{ to: 'Sam', text: 'yes' }] };
  write('links-replaced.json', previous);
  expect(store.get(null)).toEqual({ ok: true, value: previous });
});
it('keeps an unknown system and duplicate old names after connecting', () => {
  const { write, store } = setup();
  for (const machines of [
    [{ id: 'a', name: 'Laptop', system: null }],
    ['a', 'b'].map((id) => ({ id, name: 'Laptop', system: 'linux' })),
  ]) {
    write('links-replaced.json', { ...empty, machines });
    expect(store.connected(null, randomUUID(), [machine()])).toBe(true);
    expect(store.get(null)).toMatchObject({ value: { machines } });
  }
});
it.runIf(process.platform !== 'win32')(
  'keeps the notice and journal private, rejects links and hard links',
  () => {
    const { write, file, run, notice, store } = setup();
    write('other', own);
    symlinkSync(file('other'), file('links.json'));
    linkSync(file('other'), file('guest-links.json'));
    run();
    expect(store.get(null)).toMatchObject({
      value: { machines: [], unreadable: ['links.json', 'guest-links.json'] },
    });
    for (const path of [notice, file('links-migration.json')])
      expect(statSync(path).mode & 0o777).toBe(0o600);
    for (const name of ['links.json', 'guest-links.json'])
      expect(existsSync(file(name))).toBe(true);
  },
);
it.runIf(process.platform !== 'win32')(
  'reports a linked network folder without using its target',
  () => {
    const { file, write } = setup();
    write('links.json', own);
    const dir = file('network');
    symlinkSync(file('.'), dir);
    const store = createLinksReplaced(join(dir, 'links-replaced.json'));
    migrateLinks(dir);
    expect(store.get(null)).toMatchObject({ value: { unreadable: ['network'] } });
    expect(existsSync(file('links.json'))).toBe(true);
    expect(existsSync(file('links-replaced.json'))).toBe(false);
  },
);

it('publishes a staged notice after a crash before deleting the recorded file', () => {
  const { run, write, store, file } = setup();
  write('links.json', own);
  const hash = createHash('sha256').update(JSON.stringify(own)).digest('hex');
  const pending = {
    ...empty,
    machines: [{ id: laptop.machineId, name: 'Laptop', system: 'linux' }],
  };
  write('links-migration.json', {
    version: 2,
    pending,
    remaining: [{ file: 'links.json', hash }],
    retained: [],
  });
  run();
  expect(store.get(null)).toEqual({ ok: true, value: pending });
  expect(existsSync(file('links.json'))).toBe(false);
  expect(readFileSync(file('links-migration.json'), 'utf8')).not.toContain('Laptop');
});
it('finishes cleanup after a row was dismissed without restoring it', () => {
  const { run, write, file, store } = setup();
  write('links.json', own);
  const hash = createHash('sha256').update(JSON.stringify(own)).digest('hex');
  write('links-migration.json', {
    version: 2,
    remaining: [{ file: 'links.json', hash }],
    retained: [],
  });
  write('links-replaced.json', { ...empty, rules: ['kept'] });
  run();
  expect(store.get(null)).toEqual({ ok: true, value: { ...empty, rules: ['kept'] } });
  expect(existsSync(file('links.json'))).toBe(false);
});

it('preserves names of attachments stored separately from the queued message', () => {
  const { run, write, store, notice } = setup();
  write('outbox.json', {
    version: 2,
    entries: [
      {
        ...entry,
        attachmentRefs: [{ sha256: 'a'.repeat(64), name: 'report.pdf', mime: 'application/pdf' }],
      },
    ],
  });
  run();
  expect(store.get(null)).toMatchObject({
    value: { undelivered: [{ attachmentNames: ['report.pdf'] }] },
  });
  expect(readFileSync(notice, 'utf8')).not.toContain('a'.repeat(64));
});

it('a later migration keeps the person and works', () => {
  const { run, write, store, notice } = setup();
  write('links-replaced.json', { ...empty, rules: ['saved'], person: 'nima' });
  write('links.json', own);
  run();
  expect(JSON.parse(readFileSync(notice, 'utf8'))).toMatchObject({
    person: 'nima',
    rules: ['saved'],
    machines: [{ name: 'Laptop' }],
  });
  expect(store.get('nima')).toMatchObject({ value: { machines: [{ name: 'Laptop' }] } });
});

it('publishes a staged notice with the person it belongs to', () => {
  const { run, write, notice } = setup();
  write('links-migration.json', {
    version: 2,
    pending: { ...empty, rules: ['staged'], person: 'nima' },
    remaining: [],
    retained: [],
  });
  write('links.json', own);
  run();
  expect(JSON.parse(readFileSync(notice, 'utf8'))).toMatchObject({ person: 'nima' });
});

it('follows connected machines only for the person the notice belongs to', () => {
  const { write, store, notice } = setup();
  const machines = [{ id: 'a', name: 'Laptop', system: 'linux' }];
  write('links-replaced.json', { ...empty, machines, person: 'nima' });
  expect(store.connected('ben', randomUUID(), [machine()])).toBe(true);
  expect(JSON.parse(readFileSync(notice, 'utf8'))).toMatchObject({ machines });
  expect(store.connected('nima', randomUUID(), [machine()])).toBe(false);
  expect(store.get('nima')).toEqual({ ok: true, value: null });
});
