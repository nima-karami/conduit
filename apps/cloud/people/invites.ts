import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, linkSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { networkTransaction } from '@conduit/node-support/database';
import { invite } from '@conduit/protocol/network/cloud-api';
import type { FastifyInstance } from 'fastify';
import { reportFault } from '../fault';
import type { Mailer } from '../identity/accounts';
import { check, Failure, hash, routes, secret } from '../identity/sessions';
import type { CloudContext } from '../module';
import { grants, resourceOwner, share, shareable } from './grants';
import { below, lookup, rank } from './roles';
export function registerInvites(
  app: FastifyInstance,
  ctx: CloudContext,
  options: { origin: string; mailer?: Mailer },
) {
  const { db, clock } = ctx,
    route = routes(app, ctx);
  // Reproduce an active link on retry without storing the bearer token.
  // Rotating a link replaces its nonce. Restore invalidates all invitations.
  const path = join(dirname(ctx.libraryRoot), 'invite.key');
  // Starting servers serialize repairs on the same SQLite write lock. Only publish complete files.
  const key = networkTransaction(db, () => {
    const old = existsSync(path) ? readFileSync(path) : null;
    if (old?.length === 32) return old;
    const temp = `${path}.${randomUUID()}`;
    writeFileSync(temp, randomBytes(32), { flag: 'wx', mode: 0o600, flush: true });
    try {
      if (old) {
        renameSync(temp, path);
        console.warn('Replaced a damaged invitation key. Renew existing links before retrying.');
      } else {
        try {
          linkSync(temp, path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
    return readFileSync(path);
  });
  const linkToken = (id: string, nonce: string) =>
    createHmac('sha256', key)
      .update(JSON.stringify([id, nonce]))
      .digest('base64url');
  function read(id: string) {
    const row = db.prepare('SELECT * FROM invites WHERE id=? AND expires>?').get(id, clock());
    check(row, 'expired');
    const value = invite.parse({
      id,
      role: row.role,
      email: row.email,
      shares: JSON.parse(String(row.shares)),
      expiresAt: row.expires,
      state: row.waiting ? 'confirm' : 'pending',
      waiting: row.waiting
        ? db.prepare('SELECT id,name,email FROM persons WHERE id=?').get(row.waiting)
        : null,
    });
    const network = String(row.network),
      author = String(row.author);
    const target = lookup(ctx, network, value.role);
    value.shares = value.shares.filter((entry) => {
      try {
        shareable(ctx, author, network, target, entry);
        return true;
      } catch (error) {
        if (error instanceof Failure && error.error === 'no_access') return false;
        throw error;
      }
    });
    return { value, network, author, token: String(row.token) };
  }
  function managed(network: string, person: string, id: string) {
    check(ctx.permit(person, network, 'people.manage'));
    check(db.prepare('SELECT 1 FROM invites WHERE network=? AND id=?').get(network, id), 'expired');
    return read(id);
  }
  function pending(token: string) {
    const row = db
      .prepare('SELECT id FROM invites WHERE token=? AND waiting IS NULL')
      .get(hash(token));
    check(row, 'expired');
    return read(String(row.id));
  }
  function validate(network: string, author: string, role: string) {
    check(ctx.permit(author, network, 'people.manage'));
    const target = lookup(ctx, network, role);
    below(ctx, author, network, target);
    return target;
  }
  function finish(item: ReturnType<typeof read>, person: string, accept: boolean) {
    const { network, author, value } = item;
    db.prepare('DELETE FROM invites WHERE id=?').run(value.id);
    if (!accept) {
      if (!value.waiting) {
        db.prepare(
          'INSERT INTO declined_invites(token,network,person,expires) VALUES(?,?,?,?)',
        ).run(item.token, network, person, value.expiresAt);
        ctx.record(network, { who: person, what: 'declined' });
      }
      return { network: null, waiting: false };
    }
    validate(network, author, value.role);
    const existing = ctx.roleOf(person, network);
    if (!existing) {
      check(ctx.members(network).length < 1000, 'limit');
      db.prepare('INSERT INTO members VALUES(?,?,?)').run(network, person, value.role);
      ctx.record(network, { who: person, what: 'joined', role: value.role });
    }
    const previous = grants(ctx, person);
    for (const entry of value.shares) {
      if (existing && rank(existing.maxLevel) < rank(entry.level)) continue;
      const old = previous.find(
        (g) =>
          g.network === network &&
          g.to === person &&
          JSON.stringify(g.on) === JSON.stringify(entry.on),
      );
      share(ctx, author, {
        network,
        to: person,
        on: entry.on,
        level: old && rank(old.level) > rank(entry.level) ? old.level : entry.level,
        agentsToo: entry.agentsToo || !!old?.agentsToo,
      });
    }
    db.prepare('INSERT INTO joined_invites(token,network,person,expires) VALUES(?,?,?,?)').run(
      item.token,
      network,
      person,
      value.expiresAt,
    );
    return { network, waiting: false };
  }
  route('GET networks/:id/invites', ({ params, person }) => {
    check(ctx.permit(person, params.id, 'people.manage'));
    return db
      .prepare('SELECT id FROM invites WHERE network=? AND expires>?')
      .all(params.id, clock())
      .map((r) => read(String(r.id)).value);
  });
  function limit(network: string, person: string, email: string | null) {
    check(
      Number(
        db
          .prepare('SELECT count(*) AS n FROM invites WHERE network=? AND expires>?')
          .get(network, clock())?.n,
      ) < 100,
      'limit',
    );
    if (email) {
      check(
        Number(
          db
            .prepare('SELECT count(*) AS n FROM sent_invites WHERE person=? AND at>?')
            .get(person, clock() - 86400000)?.n,
        ) < 50,
        'limit',
      );
      db.prepare('INSERT INTO sent_invites VALUES(?,?)').run(person, clock());
    }
  }
  route('POST networks/:id/invites/:invite/link', ({ params, person }) =>
    networkTransaction(db, () => {
      const { network, value } = managed(params.id, person, params.invite);
      check(network === params.id && value.state === 'pending');
      const target = validate(network, person, value.role);
      for (const entry of value.shares) shareable(ctx, person, network, target, entry);
      check(
        Number(
          db
            .prepare('SELECT count(*) AS n FROM invite_renewals WHERE person=? AND at>?')
            .get(person, clock() - 3600000)?.n,
        ) < 60,
        'limit',
      );
      db.prepare('INSERT INTO invite_renewals VALUES(?,?)').run(person, clock());
      const nonce = randomUUID();
      const rotated = db
        .prepare('UPDATE invite_retries SET nonce=? WHERE id=?')
        .run(nonce, params.invite);
      const token = rotated.changes ? linkToken(params.invite, nonce) : secret();
      db.prepare('UPDATE invites SET token=? WHERE id=?').run(hash(token), params.invite);
      return { url: `${options.origin}/invite/${token}` };
    }),
  );
  // A retry can arrive on another server while the original send is still running.
  // Only the original request may send. A late confirmation supersedes a timeout.
  async function mailResult(
    id: string,
    nonce: string | null,
    email: string | null,
    url: string,
    remember: boolean,
  ) {
    const timeout = 10_000;
    if (!nonce) {
      const read = db.prepare('SELECT mailed FROM invite_retries WHERE id=?');
      const until = Date.now() + timeout;
      for (let delay = 25; Date.now() < until; delay = Math.min(500, delay * 2)) {
        const value = read.get(id)?.mailed;
        if (value !== null) return value === 1;
        await wait(Math.min(delay, until - Date.now()));
      }
    } else if (email && options.mailer) {
      const mailer = options.mailer;
      const send = async () => {
        try {
          await mailer(email, 'Conduit invitation', url);
          if (remember)
            db.prepare('UPDATE invite_retries SET mailed=1 WHERE id=? AND nonce=?').run(id, nonce);
          return true;
        } catch (error) {
          reportFault(error);
          return false;
        }
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (
          await Promise.race([
            send(),
            new Promise<false>((resolve) => {
              timer = setTimeout(() => resolve(false), timeout);
            }),
          ])
        )
          return true;
      } finally {
        clearTimeout(timer);
      }
    }
    if (!remember) return false;
    return (
      db
        .prepare('UPDATE invite_retries SET mailed=coalesce(mailed,0) WHERE id=? RETURNING mailed')
        .get(id)?.mailed === 1
    );
  }
  route('POST networks/:id/invites', async ({ params, person, body }) => {
    const network = params.id,
      id = body.id ?? randomUUID(),
      email = body.email?.toLowerCase() ?? null,
      shares = JSON.stringify(body.shares);
    const digest = hash(JSON.stringify([network, person, body.role, email, body.shares]));
    const result = networkTransaction(db, () => {
      check(ctx.permit(person, network, 'people.manage'));
      const retry =
        body.id && db.prepare('SELECT nonce,digest FROM invite_retries WHERE id=?').get(id);
      if (retry) {
        if (retry.digest) check(retry.digest === digest, 'conflict');
        const existing = db
          .prepare('SELECT * FROM invites WHERE id=? AND expires>?')
          .get(id, clock());
        check(existing && retry.nonce, 'expired');
        check(existing.network === network && existing.author === person, 'conflict');
        if (!retry.digest) {
          check(
            existing.role === body.role && existing.email === email && existing.shares === shares,
            'conflict',
          );
          db.prepare('UPDATE invite_retries SET digest=? WHERE id=?').run(digest, id);
        }
        const token = linkToken(id, String(retry.nonce));
        check(hash(token) === existing.token, 'expired');
        return {
          nonce: null,
          invite: invite.parse({
            id,
            role: body.role,
            email,
            shares: body.shares,
            expiresAt: existing.expires,
            state: 'pending',
            waiting: null,
          }),
          url: `${options.origin}/invite/${token}`,
        };
      }
      const target = validate(network, person, body.role);
      for (const entry of body.shares) shareable(ctx, person, network, target, entry);
      if (body.id) check(!db.prepare('SELECT 1 FROM invites WHERE id=?').get(id), 'conflict');
      const expires = clock() + 7 * 86400000,
        nonce = randomUUID();
      const token = body.id ? linkToken(id, nonce) : secret(),
        url = `${options.origin}/invite/${token}`;
      limit(network, person, body.email);
      if (body.id)
        db.prepare(
          'INSERT INTO invite_retries(id,nonce,digest,mailed,created) VALUES(?,?,?,NULL,?)',
        ).run(id, nonce, digest, clock());
      db.prepare('INSERT INTO invites VALUES(?,?,?,?,?,?,?,?,NULL)').run(
        id,
        network,
        person,
        hash(token),
        body.role,
        email,
        shares,
        expires,
      );
      ctx.record(network, { who: person, what: 'invited', role: body.role });
      return { nonce, invite: read(id).value, url };
    });
    const mailed = await mailResult(id, result.nonce, body.email, result.url, !!body.id);
    return { invite: result.invite, url: result.url, mailed };
  });
  route('GET invites/:token', ({ params }) => {
    const { value, network, author } = pending(params.token);
    const by = db.prepare('SELECT name,picture FROM persons WHERE id=?').get(author);
    check(by);
    return {
      network: db.prepare('SELECT name FROM networks WHERE id=?').get(network)?.name,
      by: { name: by.name, picture: by.picture ?? undefined },
      role: lookup(ctx, network, value.role).name,
      shares: value.shares.map(({ on, level }) => ({
        name:
          on.kind === 'session'
            ? String(
                db
                  .prepare(
                    "SELECT json_extract(value,'$.title') AS title FROM live_sessions WHERE machine=? AND session=?",
                  )
                  .get(on.machine, on.session)?.title ?? 'Session',
              )
            : resourceOwner(ctx, on).name,
        kind: on.kind,
        level,
      })),
      expiresAt: value.expiresAt,
    };
  });
  route('POST invites/:token/answer', ({ params, person, body }) =>
    networkTransaction(db, () => {
      if (body.accept) {
        const joined = db
          .prepare('SELECT network FROM joined_invites WHERE token=? AND person=? AND expires>?')
          .get(hash(params.token), person, clock());
        if (joined) return { network: String(joined.network), waiting: false };
        if (
          db
            .prepare('SELECT 1 FROM invites WHERE token=? AND waiting=? AND expires>?')
            .get(hash(params.token), person, clock())
        )
          return { network: null, waiting: true };
      }
      if (
        !body.accept &&
        db
          .prepare('SELECT 1 FROM declined_invites WHERE token=? AND person=? AND expires>?')
          .get(hash(params.token), person, clock())
      )
        return { network: null, waiting: false };
      const item = pending(params.token),
        { value } = item;
      check(person !== item.author);
      if (value.email)
        check(db.prepare('SELECT 1 FROM persons WHERE id=? AND email=?').get(person, value.email));
      if (body.accept && !value.email && value.shares.some((s) => s.level !== 'view')) {
        db.prepare('UPDATE invites SET waiting=? WHERE id=?').run(person, value.id);
        return { network: null, waiting: true };
      }
      return finish(item, person, body.accept);
    }),
  );
  route('POST networks/:id/invites/:invite/confirm', ({ params, person, body }) =>
    networkTransaction(db, () => {
      const item = managed(params.id, person, params.invite);
      check(item.author === person && item.network === params.id && item.value.waiting);
      finish(item, item.value.waiting.id, body.accept);
      return {};
    }),
  );
  route('DELETE networks/:id/invites/:invite', ({ params, person }) => {
    managed(params.id, person, params.invite);
    db.prepare('DELETE FROM invites WHERE id=?').run(params.invite);
    return {};
  });
}
