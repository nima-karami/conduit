import type { DatabaseSync } from 'node:sqlite';
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { CloudContext, PasskeyPurpose } from '../module';
import { createShares } from '../shares';
import type { Mailer } from './accounts';
import { check, cookie, Failure, hash, routes, source } from './sessions';
import { signIn } from './sign-in';

const signin: PasskeyPurpose = { action: 'sign-in', network: null, target: '', digest: null };
const purposeKey = (purpose: PasskeyPurpose) =>
  JSON.stringify([purpose.action, purpose.network, purpose.target, purpose.digest]);
function consume(
  db: DatabaseSync,
  now: number,
  person: string | null,
  purpose: string,
  value: unknown,
) {
  const { challenge } = (() => {
    try {
      const { response } = z
        .object({ response: z.object({ clientDataJSON: z.string() }) })
        .parse(value);
      return z
        .object({ challenge: z.string() })
        .parse(JSON.parse(Buffer.from(response.clientDataJSON, 'base64url').toString()));
    } catch {
      throw new Failure('invalid');
    }
  })();
  check(
    db
      .prepare(
        "DELETE FROM flows WHERE id=? AND kind='passkey' AND person IS ? AND value=? AND expires>?",
      )
      .run(hash(challenge), person, purpose, now).changes,
  );
  return challenge;
}
function save(
  db: DatabaseSync,
  now: number,
  person: string | null,
  purpose: string,
  challenge: string,
) {
  check(
    Number(db.prepare("SELECT count(*) AS n FROM flows WHERE kind='passkey'").get()?.n) < 10000,
    'limit',
  );
  // A signed-out sign-in has no person; its route takes a share by source instead.
  check(
    person === null ||
      Number(
        db
          .prepare(
            "SELECT count(*) AS n FROM flows WHERE kind='passkey' AND person=? AND expires>?",
          )
          .get(person, now)?.n,
      ) < 100,
    'limit',
  );
  db.prepare("INSERT INTO flows VALUES(?,'passkey',?,?,?)").run(
    hash(challenge),
    person,
    purpose,
    now + 300000,
  );
}
export function createPasskeys(
  db: DatabaseSync,
  clock: () => number,
  origin: string,
): Pick<CloudContext, 'passkeyOptions' | 'hasPasskey' | 'verifyPasskey'> {
  const rpID = new URL(origin).hostname;
  return {
    hasPasskey: (person) => !!db.prepare('SELECT 1 FROM passkeys WHERE person=?').get(person),
    async passkeyOptions(person, purpose) {
      const discover = purpose.action === 'sign-in';
      const options = await generateAuthenticationOptions({
        rpID,
        userVerification: 'required',
        ...(discover
          ? {}
          : {
              allowCredentials: db
                .prepare('SELECT id FROM passkeys WHERE person=?')
                .all(person)
                .map((row) => ({ id: String(row.id) })),
            }),
      });
      save(db, clock(), discover ? null : person, purposeKey(purpose), options.challenge);
      return { ...options };
    },
    async verifyPasskey(person, purpose, assertion) {
      const denied = { ok: false, error: 'no_access' } as const;
      try {
        const expectedChallenge = consume(
          db,
          clock(),
          purpose.action === 'sign-in' ? null : person,
          purposeKey(purpose),
          assertion,
        );
        const id = z.string().parse(assertion.id);
        const row = db
          .prepare('SELECT key,counter FROM passkeys WHERE person=? AND id=?')
          .get(person, id);
        if (!row || !(row.key instanceof Uint8Array)) return denied;
        const result = await verifyAuthenticationResponse({
          expectedChallenge,
          expectedOrigin: origin,
          expectedRPID: rpID,
          response: assertion as unknown as AuthenticationResponseJSON,
          credential: { id, publicKey: new Uint8Array(row.key), counter: Number(row.counter) },
        });
        if (
          !result.verified ||
          !db
            .prepare('UPDATE passkeys SET counter=? WHERE id=? AND person=? AND counter=?')
            .run(result.authenticationInfo.newCounter, id, person, row.counter).changes
        )
          return denied;
        return { ok: true, value: undefined };
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          String(error.code).startsWith('ERR_SQLITE')
        )
          throw error;
        return denied;
      }
    },
  };
}
export function registerPasskeys(
  app: FastifyInstance,
  ctx: CloudContext,
  origin: string,
  mailer?: Mailer,
) {
  const { db, clock } = ctx,
    route = routes(app, ctx),
    rpID = new URL(origin).hostname;
  function recent(req: FastifyRequest, person: string) {
    check(
      db
        .prepare('SELECT 1 FROM sessions WHERE token=? AND person=? AND providerAt>?')
        .get(hash(cookie(req, 'session')), person, clock() - 300000),
    );
  }
  function adding(req: FastifyRequest, person: string) {
    recent(req, person);
    check(
      Number(db.prepare('SELECT count(*) AS n FROM passkeys WHERE person=?').get(person)?.n) < 50,
      'limit',
    );
  }
  const anonymous = createShares(500, undefined, clock);
  route('POST auth/passkey/options', ({ req }) => {
    check(anonymous(source(req), 1, 300000), 'limit');
    return ctx.passkeyOptions('', signin);
  });
  route('POST auth/passkey/verify', async ({ body, req, reply }) => {
    check(typeof body.assertion.id === 'string', 'invalid');
    const row = db.prepare('SELECT person FROM passkeys WHERE id=?').get(body.assertion.id);
    check(row);
    const person = String(row.person);
    check((await ctx.verifyPasskey(person, signin, body.assertion)).ok);
    signIn(ctx, person, req, reply, mailer, false);
    return { person };
  });
  route('POST passkeys/options', async ({ person, req }) => {
    adding(req, person);
    const options = await generateRegistrationOptions({
      rpID,
      rpName: 'Conduit',
      userName: String(db.prepare('SELECT email FROM persons WHERE id=?').get(person)?.email),
      userID: Buffer.from(person),
      excludeCredentials: db
        .prepare('SELECT id FROM passkeys WHERE person=?')
        .all(person)
        .map((row) => ({ id: String(row.id) })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    save(db, clock(), person, 'register', options.challenge);
    return options;
  });
  route('POST passkeys', async ({ person, body, req }) => {
    adding(req, person);
    const expectedChallenge = consume(db, clock(), person, 'register', body.attestation);
    const result = await verifyRegistrationResponse({
      response: body.attestation as unknown as RegistrationResponseJSON,
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
    }).catch(() => {
      throw new Failure('no_access');
    });
    check(result.verified);
    adding(req, person);
    const { id, publicKey, counter } = result.registrationInfo.credential;
    db.prepare('INSERT INTO passkeys VALUES(?,?,?,?,?,?)').run(
      id,
      person,
      body.name,
      clock(),
      publicKey,
      counter,
    );
    return {};
  });
  route('DELETE passkeys/:id', ({ person, params, req }) => {
    recent(req, person);
    check(
      db.prepare('DELETE FROM passkeys WHERE id=? AND person=?').run(params.id, person).changes,
    );
    return {};
  });
}
export function purpose(
  target: string,
  action: PasskeyPurpose['action'] = 'connect-machine',
): PasskeyPurpose {
  return { action, target, network: null, digest: null };
}
export async function approve(
  ctx: CloudContext,
  person: string,
  task: PasskeyPurpose,
  assertion?: Record<string, unknown>,
) {
  if (ctx.hasPasskey(person))
    check(assertion && (await ctx.verifyPasskey(person, task, assertion)).ok);
}
