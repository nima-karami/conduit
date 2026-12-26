import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { type LinksReplaced, linksReplaced } from '@conduit/workspace/contracts/links-replaced';
import { z } from 'zod';
import { type StoredLinks, storedLinks } from '../workbench/config/links-replaced';
import { readOldFile } from './old-link-files';

const files = ['links.json', 'guest-links.json', 'outbox.json'] as const;
type File = (typeof files)[number];
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const sources = z.array(z.strictObject({ file: z.enum(files), hash: digest })).max(files.length);
const journal = z.strictObject({
  version: z.literal(2),
  pending: storedLinks.optional(),
  remaining: sources,
  retained: sources,
});
const legacy = z.strictObject({
  version: z.literal(1),
  notice: digest.nullable(),
  remaining: sources,
});
type Journal = z.infer<typeof journal>;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const systems = { windows: 'win32', linux: 'linux', macos: 'darwin' } as const;
function read(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * 1024 * 1024)
    throw Error('Unreadable links file');
  return readFileSync(file);
}
function put(file: string, value: unknown) {
  atomicWriteFileSync(file, JSON.stringify(value), undefined, { mode: 0o600, syncData: true });
}
function short(text: string) {
  if (text.length <= 200) return text;
  return `${text.slice(0, 199).replace(/[\uD800-\uDBFF]$/u, '')}…`;
}
function collect(file: File, text: string, notice: LinksReplaced) {
  if (file === 'outbox.json') {
    const parsed = readOldFile('network/outbox.json', text);
    if (!parsed) return false;
    const undelivered = parsed.entries.map(({ addresses, message, attachmentRefs }) => ({
      to: short(addresses.join(', ')),
      ...(message.subject && { subject: short(message.subject) }),
      ...((attachmentRefs?.length || message.attachments.length) && {
        attachmentNames: [...message.attachments, ...(attachmentRefs ?? [])].map((a) =>
          short(a.name.split(/[\\/]/).pop() || '…'),
        ),
      }),
      text: message.body,
    }));
    const valid = linksReplaced.shape.undelivered.safeParse(undelivered);
    if (!valid.success) return false;
    notice.undelivered = valid.data;
  } else if (file === 'links.json') {
    const parsed = readOldFile('network/links.json', text);
    if (!parsed) return false;
    const machines = parsed.links.map(({ machineId, name, machine }) => ({
      id: machineId,
      name,
      system: machine ? systems[machine.os] : null,
    }));
    const valid = linksReplaced.shape.machines.safeParse(machines);
    if (!valid.success) return false;
    notice.machines = valid.data;
  } else {
    const parsed = readOldFile('network/guest-links.json', text);
    if (!parsed) return false;
    const people = parsed.links.map(({ machineId, name }) => ({ id: `guest:${machineId}`, name }));
    const valid = linksReplaced.shape.people.safeParse(people);
    if (!valid.success) return false;
    notice.people = valid.data;
  }
  return true;
}

function recover(marker: string): Journal {
  const bytes = read(marker);
  if (bytes) {
    let value: unknown;
    try {
      value = JSON.parse(bytes.toString());
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    const current = journal.safeParse(value);
    if (current.success) return current.data;
    // Version one only recorded hashes after successfully saving the notice.
    const old = legacy.safeParse(value);
    if (old.success) return { version: 2, remaining: old.data.remaining, retained: [] };
    if (
      value &&
      typeof value === 'object' &&
      'version' in value &&
      typeof value.version === 'number' &&
      value.version > 2
    )
      throw Error('Newer migration record');
  }
  return { version: 2, remaining: [], retained: [] };
}
function combine(old: StoredLinks, next: LinksReplaced): StoredLinks {
  function merge<T extends { id: string }>(before: T[], after: T[]) {
    return [...new Map([...before, ...after].map((row) => [row.id, row])).values()];
  }
  return storedLinks.parse({
    ...old,
    machines: merge(old.machines, next.machines),
    people: merge(old.people, next.people),
    rules: old.rules,
    undelivered: [...old.undelivered, ...next.undelivered],
    unreadable: [...new Set([...old.unreadable, ...next.unreadable])],
  });
}
function finish(dir: string, marker: string, destination: string, work: Journal) {
  if (work.pending) {
    put(destination, work.pending);
    delete work.pending;
    // From here on the owner may edit or dismiss the notice independently of deletion.
    put(marker, work);
  }
  if (!work.remaining.length) return;
  for (const { file, hash: expected } of work.remaining) {
    const path = join(dir, file);
    const current = read(path);
    if (current && hash(current) === expected) unlinkSync(path);
  }
  work.remaining = [];
  put(marker, work);
}

export function migrateLinks(dir: string): void {
  const folder = lstatSync(dir, { throwIfNoEntry: false });
  if (!folder?.isDirectory()) return;
  const marker = join(dir, 'links-migration.json');
  const destination = join(dir, 'links-replaced.json');
  const work = recover(marker);
  finish(dir, marker, destination, work);
  const fresh: LinksReplaced = {
    machines: [],
    people: [],
    rules: [],
    unreadable: [],
    undelivered: [],
  };
  const retained: Journal['retained'] = [];
  for (const file of files) {
    let fingerprint = hash(Buffer.from('unreadable'));
    try {
      const data = read(join(dir, file));
      if (!data) continue;
      fingerprint = hash(data);
      if (collect(file, new TextDecoder('utf-8', { fatal: true }).decode(data), fresh)) {
        work.remaining.push({ file, hash: fingerprint });
        continue;
      }
    } catch {
      // Unsafe, unreadable and newer files must stay in place.
    }
    retained.push({ file, hash: fingerprint });
    if (!work.retained.some((r) => r.file === file && r.hash === fingerprint))
      fresh.unreadable.push(file);
  }
  if (!work.remaining.length && JSON.stringify(retained) === JSON.stringify(work.retained)) return;
  work.retained = retained;
  if (Object.values(fresh).some((rows) => rows.length)) {
    const existing = read(destination);
    work.pending = existing
      ? combine(storedLinks.parse(JSON.parse(existing.toString())), fresh)
      : fresh;
  }
  put(marker, work);
  finish(dir, marker, destination, work);
}
