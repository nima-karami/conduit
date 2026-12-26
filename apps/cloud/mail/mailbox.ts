import { networkTransaction } from '@conduit/node-support/database';
import { CLOCK_SKEW_MS } from '@conduit/protocol/network/channel';
import type { MailBatch } from '@conduit/protocol/network/mail-batch';
import {
  MAIL_LIFETIME_MS,
  MAILBOX_BYTES,
  MAILBOX_LETTERS,
  type SealedMail,
} from '@conduit/protocol/network/tasks';
import { decodeJwt } from 'jose';
import { check } from '../identity/sessions';
import type { CloudContext } from '../module';

export const schema = `
CREATE TABLE mail(id TEXT PRIMARY KEY,sender TEXT REFERENCES devices ON DELETE CASCADE,recipient TEXT,serial TEXT,expires INTEGER,bytes INTEGER,sealed TEXT,state TEXT,updated INTEGER);
CREATE INDEX incoming_mail ON mail(recipient,state);
CREATE INDEX outgoing_mail ON mail(sender,state);
CREATE INDEX expiring_mail ON mail(expires);
CREATE TRIGGER revoke_mail AFTER UPDATE OF revoked ON devices WHEN new.revoked=1 BEGIN
 DELETE FROM mail WHERE sender=new.id;
 UPDATE mail SET state='removed',sealed=NULL,updated=network_clock() WHERE recipient=new.id AND state IN ('waiting','key_changed');
END;
CREATE TRIGGER delete_mail AFTER DELETE ON devices BEGIN
 UPDATE mail SET state='removed',sealed=NULL,updated=network_clock() WHERE recipient=old.id AND state IN ('waiting','key_changed');
END;
`;
export const batchSchema = `
CREATE TABLE mail_batches(id TEXT PRIMARY KEY,sender TEXT NOT NULL,recipient TEXT NOT NULL,expires INTEGER NOT NULL,ids TEXT NOT NULL,state TEXT NOT NULL);
CREATE INDEX mail_batch_expiry ON mail_batches(expires);
CREATE TABLE mail_batch_members(letter TEXT PRIMARY KEY,batch TEXT NOT NULL REFERENCES mail_batches(id) ON DELETE CASCADE);
CREATE INDEX mail_members_by_batch ON mail_batch_members(batch);
`;

// A renewed certificate can still name the same encryption key for queued mail.
export const serialHistory = `
CREATE TABLE mail_serials(device TEXT REFERENCES devices ON DELETE CASCADE,serial TEXT,until INTEGER,PRIMARY KEY(device,serial));
CREATE INDEX mail_serial_expiry ON mail_serials(until);
CREATE TRIGGER remember_mail_key AFTER UPDATE OF certificate ON devices
WHEN old.kind='engine' AND old.certificate IS NOT NULL AND new.certificate IS NOT NULL BEGIN
 DELETE FROM mail_serials WHERE device=old.id AND mail_key(old.certificate)<>mail_key(new.certificate);
 INSERT OR REPLACE INTO mail_serials SELECT old.id,mail_serial(old.certificate),network_clock()+${MAIL_LIFETIME_MS}
 WHERE mail_key(old.certificate)=mail_key(new.certificate);
END;
`;
export function createMailbox(ctx: CloudContext, canRoute: (a: string, b: string) => boolean) {
  const { db, clock } = ctx;
  const target = db.prepare(
    "SELECT certificate FROM devices WHERE id=? AND kind='engine' AND revoked=0",
  );
  const personOf = db.prepare('SELECT person,kind FROM devices WHERE id=? AND revoked=0');
  db.function('mail_key', (cert) => JSON.stringify(decodeJwt(String(cert)).encrypt));
  db.function('mail_serial', (cert) => String(decodeJwt(String(cert)).serial));
  const previous = db.prepare('SELECT 1 FROM mail_serials WHERE device=? AND serial=? AND until>?');
  function known(device: string, certificate: string, serial: string) {
    return decodeJwt(certificate).serial === serial || !!previous.get(device, serial, clock());
  }
  const outcome = db.prepare(
    "UPDATE mail SET state=?,sealed=NULL,bytes=0,updated=? WHERE id=? AND recipient=? AND state='waiting' RETURNING sender",
  );
  const batch = db.prepare('SELECT * FROM mail_batches WHERE id=?');
  const member = db.prepare(
    'SELECT b.* FROM mail_batches b JOIN mail_batch_members m ON m.batch=b.id WHERE m.letter=?',
  );
  const savedLetter = db.prepare('SELECT sender,recipient,state,expires FROM mail WHERE id=?');
  const addBatch = db.prepare("INSERT INTO mail_batches VALUES(?,?,?,?,?,'waiting')");
  const addMember = db.prepare('INSERT INTO mail_batch_members VALUES(?,?)');
  const batchState = db.prepare("UPDATE mail_batches SET state=? WHERE id=? AND state='waiting'");
  const completeBatch = db.prepare(`UPDATE mail SET state=?,sealed=NULL,bytes=0,updated=?
    WHERE id IN (SELECT letter FROM mail_batch_members WHERE batch=?)`);
  const incomplete = db.prepare(`SELECT 1 FROM mail_batch_members m JOIN mail ON mail.id=m.letter
    WHERE m.batch=? AND mail.state!='delivered' LIMIT 1`);
  function endBatch(id: string, state: string) {
    if (batchState.run(state, id).changes) completeBatch.run(state, clock(), id);
  }
  const seen = db.prepare(
    `DELETE FROM mail WHERE id=? AND sender=? AND state IN ('removed','expired','key_changed','delivered','refused')
      AND NOT EXISTS (SELECT 1 FROM mail_batch_members m JOIN mail_batches b ON b.id=m.batch
        WHERE m.letter=mail.id AND b.state='waiting')`,
  );
  const update = db.prepare('UPDATE mail SET state=?,sealed=NULL,updated=? WHERE id=?');
  const position = db.prepare('SELECT rowid FROM mail WHERE id=? AND recipient=?');
  const waiting = db.prepare(
    "SELECT id,sender,recipient,serial,expires,state FROM mail WHERE state IN ('waiting','key_changed')",
  );
  function refresh() {
    const now = clock();
    const notified = new Set<string>();
    for (const row of waiting.all()) {
      const sender = String(row.sender),
        recipient = String(row.recipient);
      const device = target.get(recipient);
      const state =
        Number(row.expires) <= now
          ? 'expired'
          : !device || !canRoute(sender, recipient)
            ? 'removed'
            : !known(recipient, String(device.certificate), String(row.serial))
              ? 'key_changed'
              : null;
      if (state && state !== row.state) {
        const related = member.get(String(row.id));
        if (related && state !== 'key_changed') endBatch(String(related.id), state);
        else update.run(state, now, row.id);
        notified.add(sender);
      }
    }
    for (const sender of notified) ctx.notify(sender, { t: 'mail' });
  }
  function enqueue(
    sender: string,
    body: SealedMail,
    notify = (device: string) => ctx.notify(device, { t: 'mail' }),
  ) {
    const { id, to, keySerial, expiresAt, sealed } = body;
    const now = clock(),
      device = target.get(to);
    check(device && canRoute(sender, to));
    check(expiresAt > now && expiresAt <= now + MAIL_LIFETIME_MS + CLOCK_SKEW_MS, 'expired');
    check(
      /^[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/.test(sealed),
      'invalid',
    );
    const link = member.get(id);
    if (link) {
      check(link.sender === sender && link.recipient === to, 'conflict');
      if (link.state !== 'waiting') {
        notify(sender);
        return;
      }
    }
    const old = savedLetter.get(id);
    if (old) {
      check(old.sender === sender && old.recipient === to, 'conflict');
      if (link && old.state === 'waiting') {
        notify(to);
        return;
      }
      if (old.state === 'delivered' || old.state === 'refused') {
        // That is final. Its sender only has yet to see it.
        notify(sender);
        return;
      }
      check(Number(old.expires) > now && old.state !== 'removed', 'expired');
    }
    check(known(to, String(device.certificate), keySerial), 'stale');
    const size = Buffer.byteLength(sealed);
    const source = personOf.get(sender);
    check(source);
    const total = db
      .prepare(
        `SELECT coalesce(sum(bytes),0) AS bytes,count(*) AS n,
         count(*) FILTER (WHERE sender=?) AS own,count(*) FILTER (WHERE devices.person=? AND devices.kind='client') AS persons
         FROM mail JOIN devices ON devices.id=mail.sender
         WHERE recipient=? AND mail.id<>? AND state IN ('waiting','key_changed','delivered','refused')`,
      )
      .get(sender, source.person, to, id);
    check(
      Number(total?.bytes) + size <= MAILBOX_BYTES &&
        Number(total?.n) < MAILBOX_LETTERS.all &&
        Number(total?.own) < MAILBOX_LETTERS.sender &&
        (source.kind !== 'client' || Number(total?.persons) < MAILBOX_LETTERS.sender),
      'mailbox_full',
    );

    // One that is sent again keeps its place, because readers go on after a letter they know.
    db.prepare(`INSERT INTO mail VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
 serial=excluded.serial,expires=excluded.expires,bytes=excluded.bytes,sealed=excluded.sealed,state=excluded.state,updated=excluded.updated`).run(
      id,
      sender,
      to,
      keySerial,
      Math.min(expiresAt, Number(old?.expires ?? expiresAt)),
      size,
      sealed,
      'waiting',
      now,
    );
    notify(to);
  }
  function enqueueBatch(sender: string, input: MailBatch) {
    const { batch: id, envelopes } = input;
    const destination = envelopes[0].to;
    check(target.get(destination) && canRoute(sender, destination));
    const expires = envelopes[0].expiresAt;
    const ids = JSON.stringify(envelopes.map((item) => item.id).toSorted());
    const notify = new Set<string>();
    networkTransaction(db, () => {
      const before = batch.get(id);
      if (before) {
        check(
          before.sender === sender &&
            before.recipient === destination &&
            before.ids === ids &&
            before.expires === expires,
          'conflict',
        );
        notify.add(before.state === 'waiting' ? destination : sender);
        return;
      }
      for (const item of envelopes)
        check(!member.get(item.id) && !savedLetter.get(item.id), 'conflict');
      addBatch.run(id, sender, destination, expires, ids);
      for (const item of envelopes) addMember.run(item.id, id);
      for (const item of envelopes) enqueue(sender, item, (device) => notify.add(device));
    });
    for (const device of notify) ctx.notify(device, { t: 'mail' });
  }
  return {
    enqueue,
    enqueueBatch,
    refresh,
    /** In the order of rowid, which a letter keeps: what comes meanwhile gets a higher one. */
    list(device: string, after?: string) {
      refresh();
      let place = 0;
      if (after !== undefined) {
        const row = position.get(after, device);
        check(row, 'not_found');
        place = Number(row.rowid);
      }
      const page = [];
      let bytes = Buffer.byteLength(JSON.stringify({ ok: true, value: [] }));
      for (const item of db
        .prepare(
          `SELECT id,sender AS "from",recipient AS "to",serial AS keySerial,expires AS expiresAt,sealed FROM mail WHERE recipient=? AND state='waiting' AND rowid>? ORDER BY rowid`,
        )
        .iterate(device, place)) {
        if (!canRoute(String(item.from), device)) continue;
        const off = db
          .prepare('SELECT 1 FROM presence WHERE machine IN (?,?) AND remote=0')
          .get(item.from, device);
        if (off) continue;
        bytes += Buffer.byteLength(JSON.stringify(item)) + (page.length ? 1 : 0);
        if (page.length && bytes > 4 * 1024 * 1024) break;
        page.push(item);
      }
      return page;
    },
    returned(device: string) {
      refresh();
      return db
        .prepare(
          `SELECT id,recipient AS "to",state AS why FROM mail WHERE sender=? AND state IN ('removed','expired','key_changed','delivered','refused')
            AND (state='key_changed' OR NOT EXISTS (
              SELECT 1 FROM mail_batch_members m JOIN mail_batches b ON b.id=m.batch
              WHERE m.letter=mail.id AND b.state='waiting'
            )) ORDER BY updated DESC LIMIT 1000`,
        )
        .all(device);
    },
    /** Its receiver says what became of it, once. Its sender says that it has seen that. */
    acknowledge(device: string, ids: string[], refused: string[]) {
      let removed = 0;
      const senders = new Set<string>();
      const tell = (state: 'delivered' | 'refused', id: string) => {
        const row = outcome.get(state, clock(), id, device);
        if (!row) return false;
        const related = member.get(id);
        if (!related) senders.add(String(row.sender));
        else if (state === 'refused' || !incomplete.get(String(related.id))) {
          endBatch(String(related.id), state);
          senders.add(String(row.sender));
        }
        return true;
      };
      for (const id of ids) if (tell('delivered', id) || seen.run(id, device).changes) removed += 1;
      for (const id of refused) if (tell('refused', id)) removed += 1;
      return { removed, senders };
    },
  };
}
