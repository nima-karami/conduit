import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { networkTransaction } from '@conduit/node-support/database';
import { freeDiskBytes } from '@conduit/node-support/disk-space';
import { CLOCK_SKEW_MS } from '@conduit/protocol/network/channel';
import {
  ATTACHMENT_ITEMS,
  ATTACHMENT_MESSAGE_BYTES,
  ATTACHMENT_PART_BYTES,
  ATTACHMENT_PARTS,
  type AttachmentManifest,
  attachmentManifest,
} from '@conduit/protocol/network/message-attachments';
import { MAIL_LIFETIME_MS, MAILBOX_LETTERS } from '@conduit/protocol/network/tasks';

const DISK_FLOOR = 2n * 1024n ** 3n;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_BYTES = 1024 ** 3;
const SENDER_BYTES = 40 * 1024 * 1024;
const RECEIPTS_PER_SENDER = 1000;
const diskTurns = new WeakMap<DatabaseSync, Promise<unknown>>();

export interface AttachmentGroup {
  sender: string;
  person: string;
  from: string;
  recipient: string;
  message: string;
  expiresAt: number;
}

interface Part {
  file: string;
  index: number;
  bytes: Uint8Array;
  totalBytes?: number;
}

type AssembledAttachments =
  | { status: 'waiting' | 'refused' | 'delivered' | 'disk_full' | 'daily_limit' }
  | { status: 'ready'; files: { name: string; bytes: Buffer }[] };

type GroupState = 'waiting' | 'refused' | 'delivered' | 'disk_full' | 'daily_limit';
type Row = Record<string, unknown>;
function group(row: Row): AttachmentGroup {
  return {
    sender: String(row.sender),
    person: String(row.person),
    from: String(row.source),
    recipient: String(row.recipient),
    message: String(row.message),
    expiresAt: Number(row.expires),
  };
}
function matches(row: Row, ref: AttachmentGroup): boolean {
  return (
    row.person === ref.person &&
    row.source === ref.from &&
    row.recipient === ref.recipient &&
    row.expires === ref.expiresAt
  );
}

export function createAttachmentStore(
  db: DatabaseSync,
  now = Date.now,
  options: { available?: () => Promise<bigint>; owner?: string; dailyLimit?: number } = {},
) {
  const location = db.location();
  const free = options.available ?? (location ? () => freeDiskBytes(dirname(location)) : undefined);
  function inDiskTurn<T>(run: (bytes: bigint | undefined) => T): Promise<T> {
    const result = (diskTurns.get(db) ?? Promise.resolve()).then(async () => {
      // The old link receiver also refused attachments when it could not read disk capacity.
      const bytes = free && (await free().catch(() => 0n));
      return run(bytes);
    });
    diskTurns.set(
      db,
      // The caller has the failure. The next turn only waits for this one.
      result.catch(() => {}),
    );
    return result;
  }
  db.exec(`CREATE TABLE IF NOT EXISTS message_attachment_groups (
    sender TEXT, message TEXT, person TEXT NOT NULL, source TEXT NOT NULL,
    recipient TEXT NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL,
    PRIMARY KEY (sender, message)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS message_attachment_expiry ON message_attachment_groups(expires);
  CREATE TABLE IF NOT EXISTS message_attachment_parts (
    sender TEXT, message TEXT, file TEXT, part INTEGER, bytes BLOB NOT NULL,
    PRIMARY KEY (sender, message, file, part),
    FOREIGN KEY (sender, message) REFERENCES message_attachment_groups(sender, message) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS message_attachment_reservations (
    sender TEXT, message TEXT, declared INTEGER NOT NULL, remaining INTEGER NOT NULL,
    PRIMARY KEY (sender, message),
    FOREIGN KEY (sender, message) REFERENCES message_attachment_groups(sender, message) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS message_attachment_admissions (
    sender TEXT, message TEXT, person TEXT NOT NULL, bytes INTEGER NOT NULL,
    accepted INTEGER NOT NULL, delivered INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (sender, message)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS message_attachment_admission_person
    ON message_attachment_admissions(person, accepted);`);
  const expired = db.prepare('DELETE FROM message_attachment_groups WHERE expires<=?');
  const find = db.prepare('SELECT * FROM message_attachment_groups WHERE sender=? AND message=?');
  const open = db.prepare("SELECT * FROM message_attachment_groups WHERE state='waiting'");
  const openCount = db.prepare(
    "SELECT count(*) AS n FROM message_attachment_groups WHERE sender=? AND state='waiting'",
  );
  const insert = db.prepare('INSERT INTO message_attachment_groups VALUES (?,?,?,?,?,?,?)');
  const setState = db.prepare(
    'UPDATE message_attachment_groups SET state=? WHERE sender=? AND message=?',
  );
  const remove = db.prepare('DELETE FROM message_attachment_parts WHERE sender=? AND message=?');
  const release = db.prepare(
    'DELETE FROM message_attachment_reservations WHERE sender=? AND message=?',
  );
  const reservation = db.prepare(
    'SELECT declared,remaining FROM message_attachment_reservations WHERE sender=? AND message=?',
  );
  const reserve = db.prepare(`INSERT INTO message_attachment_reservations VALUES (?,?,?,?)
    ON CONFLICT(sender,message) DO UPDATE SET remaining=excluded.remaining`);
  const reservedElsewhere = db.prepare(`SELECT coalesce(sum(remaining),0) AS bytes
    FROM message_attachment_reservations WHERE sender!=? OR message!=?`);
  const part = db.prepare(
    'SELECT bytes FROM message_attachment_parts WHERE sender=? AND message=? AND file=? AND part=?',
  );
  const save = db.prepare('INSERT INTO message_attachment_parts VALUES (?,?,?,?,?)');
  const parts = db.prepare(
    'SELECT file, part, bytes FROM message_attachment_parts WHERE sender=? AND message=? ORDER BY file, part',
  );
  const usage = db.prepare(`SELECT coalesce(sum(length(bytes)),0) AS senderBytes,
    coalesce(sum(length(bytes)) FILTER (WHERE message=?),0) AS messageBytes,
    count(*) FILTER (WHERE message=?) AS messageParts
    FROM message_attachment_parts WHERE sender=?`);
  const admitted = db.prepare(
    'SELECT bytes,accepted FROM message_attachment_admissions WHERE sender=? AND message=?',
  );
  const admittedByPerson = db.prepare(`SELECT coalesce(sum(bytes),0) AS bytes
    FROM message_attachment_admissions
    WHERE person=? AND accepted>? AND (sender!=? OR message!=?)`);
  const admit = db.prepare(`INSERT INTO message_attachment_admissions
    (sender,message,person,bytes,accepted) VALUES (?,?,?,?,?)
    ON CONFLICT(sender,message) DO UPDATE SET bytes=excluded.bytes`);
  const delivered = db.prepare(
    'UPDATE message_attachment_admissions SET delivered=1 WHERE sender=? AND message=?',
  );
  const unadmit = db.prepare(
    'DELETE FROM message_attachment_admissions WHERE sender=? AND message=?',
  );
  const clampAdmissions = db.prepare(
    'UPDATE message_attachment_admissions SET accepted=? WHERE accepted>?',
  );
  const expireAdmissions = db.prepare(`DELETE FROM message_attachment_admissions WHERE accepted<=?
    OR (delivered=0 AND NOT EXISTS (
      SELECT 1 FROM message_attachment_groups AS g
      WHERE g.sender=message_attachment_admissions.sender AND g.message=message_attachment_admissions.message
    ))`);
  const trim = db.prepare(`DELETE FROM message_attachment_groups WHERE rowid IN (
    SELECT rowid FROM message_attachment_groups WHERE sender=? AND state!='waiting'
    ORDER BY expires DESC,rowid DESC LIMIT -1 OFFSET ?
  )`);
  const expire = () => {
    const time = now();
    expired.run(time);
    clampAdmissions.run(time, time);
    expireAdmissions.run(time - DAY_MS);
  };
  const current = (ref: AttachmentGroup) => {
    const time = now();
    return (
      Number.isSafeInteger(ref.expiresAt) &&
      ref.expiresAt > time &&
      ref.expiresAt <= time + MAIL_LIFETIME_MS + CLOCK_SKEW_MS
    );
  };

  function writeOutcome(ref: AttachmentGroup, state: GroupState, known: Row | undefined) {
    if (known && (!matches(known, ref) || known.state !== 'waiting')) return;
    if (known) setState.run(state, ref.sender, ref.message);
    else
      insert.run(
        ref.sender,
        ref.message,
        ref.person,
        ref.from,
        ref.recipient,
        ref.expiresAt,
        state,
      );
    remove.run(ref.sender, ref.message);
    release.run(ref.sender, ref.message);
    if (state === 'delivered') delivered.run(ref.sender, ref.message);
    else unadmit.run(ref.sender, ref.message);
    trim.run(ref.sender, RECEIPTS_PER_SENDER);
  }

  function conclude(ref: AttachmentGroup, state: GroupState) {
    if (current(ref))
      networkTransaction(db, () => writeOutcome(ref, state, find.get(ref.sender, ref.message)));
  }

  function hasDiskRoom(ref: AttachmentGroup, disk: bigint | undefined, required: number) {
    if (disk === undefined) return true;
    const other = Number(reservedElsewhere.get(ref.sender, ref.message)?.bytes ?? 0);
    return disk >= DISK_FLOOR + BigInt(required + other);
  }

  return {
    async append(
      ref: AttachmentGroup,
      value: Part,
      mayStore = () => true,
    ): Promise<'stored' | 'limit' | 'refused' | 'disk_full' | 'daily_limit' | 'no_access'> {
      if (
        !current(ref) ||
        !Number.isSafeInteger(value.index) ||
        value.index < 0 ||
        value.index >= ATTACHMENT_PARTS ||
        value.bytes.byteLength > ATTACHMENT_PART_BYTES ||
        (value.totalBytes !== undefined &&
          (!Number.isSafeInteger(value.totalBytes) ||
            value.totalBytes < value.bytes.byteLength ||
            value.totalBytes > ATTACHMENT_MESSAGE_BYTES))
      )
        return 'refused';
      return inDiskTurn((disk) => {
        if (!db.isOpen) return 'refused';
        if (!mayStore()) {
          conclude(ref, 'refused');
          return 'no_access';
        }
        return networkTransaction(db, () => {
          expire();
          if (!current(ref)) return 'refused';
          const known = find.get(ref.sender, ref.message);
          if (known && (!matches(known, ref) || known.state === 'refused')) return 'refused';
          if (known?.state === 'disk_full' || known?.state === 'daily_limit') return known.state;
          if (known?.state === 'delivered') return 'stored';
          const duplicate = part.get(ref.sender, ref.message, value.file, value.index)?.bytes;
          if (duplicate instanceof Uint8Array)
            return Buffer.from(duplicate).equals(value.bytes) ? 'stored' : 'refused';
          const counts = usage.get(ref.message, ref.message, ref.sender);
          const currentReservation = reservation.get(ref.sender, ref.message);
          const declared = currentReservation
            ? Number(currentReservation.declared)
            : value.totalBytes;
          const stored = Number(counts?.messageBytes ?? 0);
          const remaining = declared === undefined ? value.bytes.byteLength : declared - stored;
          if (declared !== value.totalBytes || remaining < value.bytes.byteLength) {
            writeOutcome(ref, 'refused', known);
            return 'refused';
          }
          if (
            Number(counts?.messageBytes) + value.bytes.byteLength > ATTACHMENT_MESSAGE_BYTES ||
            Number(counts?.senderBytes) + value.bytes.byteLength > SENDER_BYTES ||
            Number(counts?.messageParts) >= ATTACHMENT_PARTS + ATTACHMENT_ITEMS ||
            (!known && Number(openCount.get(ref.sender)?.n) >= MAILBOX_LETTERS.sender)
          )
            return 'limit';
          if (!hasDiskRoom(ref, disk, remaining)) {
            writeOutcome(ref, 'disk_full', known);
            return 'disk_full';
          }
          if (options.owner !== undefined && ref.person !== options.owner) {
            const time = now();
            const previous = admitted.get(ref.sender, ref.message);
            // A declared message is charged on its first accepted part for the whole transfer.
            // A legacy part has no total, so only the new bytes can be counted.
            if ((!previous && !currentReservation) || declared === undefined) {
              const requested = declared ?? Number(previous?.bytes ?? 0) + value.bytes.byteLength;
              const counted = Number(
                admittedByPerson.get(ref.person, time - DAY_MS, ref.sender, ref.message)?.bytes ??
                  0,
              );
              if (counted + requested > (options.dailyLimit ?? DAILY_BYTES)) {
                writeOutcome(ref, 'daily_limit', known);
                return 'daily_limit';
              }
              admit.run(ref.sender, ref.message, ref.person, requested, time);
            }
          }
          if (!known)
            insert.run(
              ref.sender,
              ref.message,
              ref.person,
              ref.from,
              ref.recipient,
              ref.expiresAt,
              'waiting',
            );
          if (declared !== undefined)
            reserve.run(ref.sender, ref.message, declared, remaining - value.bytes.byteLength);
          save.run(ref.sender, ref.message, value.file, value.index, value.bytes);
          return 'stored';
        });
      });
    },
    assemble(ref: AttachmentGroup, manifest: AttachmentManifest): AssembledAttachments {
      const refuse = (): AssembledAttachments => {
        conclude(ref, 'refused');
        return { status: 'refused' };
      };
      if (!current(ref)) return { status: 'refused' };
      const known = find.get(ref.sender, ref.message);
      if (known && (!matches(known, ref) || known.state === 'refused'))
        return { status: 'refused' };
      if (known?.state === 'disk_full' || known?.state === 'daily_limit')
        return { status: known.state };
      if (known?.state === 'delivered') return { status: 'delivered' };
      if (!attachmentManifest.safeParse(manifest).success) return refuse();
      if (!known) return { status: 'waiting' };
      const declared = reservation.get(ref.sender, ref.message);
      const size = manifest.reduce((sum, file) => sum + file.size, 0);
      if (declared && Number(declared.declared) !== size) return refuse();
      const expected = new Map(manifest.map((item) => [item.id, item]));
      const ordered = new Map<string, Buffer[]>();
      for (const row of parts.all(ref.sender, ref.message)) {
        const file = expected.get(String(row.file));
        const index = Number(row.part);
        if (!file || index < 0 || index >= file.parts || !(row.bytes instanceof Uint8Array))
          return refuse();
        const length = Math.min(ATTACHMENT_PART_BYTES, file.size - index * ATTACHMENT_PART_BYTES);
        if (row.bytes.byteLength !== length) return refuse();
        const chunks = ordered.get(file.id) ?? [];
        chunks.push(Buffer.from(row.bytes));
        ordered.set(file.id, chunks);
      }
      const files = [];
      for (const file of manifest) {
        const chunks = ordered.get(file.id);
        if (!chunks || chunks.length !== file.parts) return { status: 'waiting' };
        const bytes = Buffer.concat(chunks, file.size);
        if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) return refuse();
        files.push({ name: file.name, bytes });
      }
      return { status: 'ready', files };
    },
    reserveDelivery(
      ref: AttachmentGroup,
      files: readonly { bytes: Uint8Array }[],
      mayStore = () => true,
    ) {
      const bytes = files.reduce((total, file) => total + file.bytes.byteLength, 0);
      return inDiskTurn((disk) => {
        if (!db.isOpen) return 'refused' as const;
        if (!mayStore()) {
          conclude(ref, 'refused');
          return 'no_access' as const;
        }
        return networkTransaction(db, () => {
          const known = find.get(ref.sender, ref.message);
          if (!current(ref) || !known || !matches(known, ref)) return 'refused' as const;
          if (known.state === 'disk_full' || known.state === 'daily_limit') return known.state;
          if (known.state !== 'waiting') return 'refused' as const;
          if (!hasDiskRoom(ref, disk, bytes)) {
            writeOutcome(ref, 'disk_full', known);
            return 'disk_full';
          }
          reserve.run(ref.sender, ref.message, bytes, bytes);
          return 'stored' as const;
        });
      });
    },
    releaseDelivery: (ref: AttachmentGroup) => {
      const held = reservation.get(ref.sender, ref.message);
      if (held) reserve.run(ref.sender, ref.message, Number(held.declared), 0);
    },
    expire,
    finish: (ref: AttachmentGroup) => conclude(ref, 'delivered'),
    discard: (ref: AttachmentGroup) => conclude(ref, 'refused'),
    discardWhen(check: (ref: AttachmentGroup) => boolean) {
      expire();
      for (const row of open.all()) {
        const ref = group(row);
        if (check(ref)) conclude(ref, 'refused');
      }
    },
  };
}
