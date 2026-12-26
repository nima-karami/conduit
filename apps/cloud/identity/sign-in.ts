import { randomUUID } from 'node:crypto';
import { networkTransaction } from '@conduit/node-support/database';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { sendEmail } from '../mail/email';
import type { CloudContext } from '../module';
import type { Mailer } from './accounts';
import { announce, retire } from './devices';
import { check, cookie, hash, secret, setCookie } from './sessions';

export function signIn(
  ctx: CloudContext,
  person: string,
  req: FastifyRequest,
  reply: FastifyReply,
  mailer: Mailer | undefined,
  provider: boolean,
) {
  const { db, clock } = ctx;
  const token = secret(),
    device = randomUUID();
  const retired: string[] = [];
  networkTransaction(db, () => {
    const pending = db
      .prepare(
        "DELETE FROM flows WHERE id=? AND person=? AND kind='link' AND expires>? RETURNING value",
      )
      .get(hash(cookie(req, 'link')), person, clock());
    if (pending) {
      const { provider, subject } = JSON.parse(String(pending.value));
      db.prepare('INSERT INTO providers VALUES(?,?,?)').run(provider, subject, person);
      setCookie(reply, 'link', '', 0);
    }
    const old = db
      .prepare('SELECT device,person FROM sessions WHERE token=? AND browser=1')
      .get(hash(cookie(req, 'session')));
    if (old) {
      retire(ctx, String(old.person), String(old.device));
      retired.push(String(old.device));
    }
    if (ctx.devicesOf(person).length >= 50) {
      const oldest = db
        .prepare(
          'SELECT d.id FROM devices d JOIN sessions s ON d.id=s.device WHERE d.person=? AND d.revoked=0 AND s.browser=1 ORDER BY d.seen,d.rowid LIMIT 1',
        )
        .get(person);
      check(oldest, 'limit');
      retire(ctx, person, String(oldest.id));
      retired.push(String(oldest.id));
    }
    db.prepare(
      "INSERT INTO devices(id,person,kind,name,seen) VALUES(?,?,'client','Browser',?)",
    ).run(device, person, clock());
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?,1,?)').run(
      hash(token),
      person,
      device,
      clock() + 2592000000,
      provider ? clock() : null,
    );
  });
  for (const id of retired) ctx.notify(id, { t: 'signed-out' });
  setCookie(reply, 'session', token, 2592000);
  announce(ctx, person, { t: 'device-signed-in', device });
  const email = String(db.prepare('SELECT email FROM persons WHERE id=?').get(person)?.email);
  if (mailer)
    sendEmail(mailer, email, 'New Conduit sign-in', 'Review signed-in devices in Account.');
}
