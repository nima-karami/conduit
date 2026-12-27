import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { networkTransaction } from '@conduit/node-support/database';
import { CLOCK_SKEW_MS } from '@conduit/protocol/network/channel';
import type { CloudBody } from '@conduit/protocol/network/cloud-api';
import type { NetworkEvent } from '@conduit/protocol/network/directory';
import {
  ADMISSION_LIFETIME_MS,
  CERTIFICATE_LIFETIME_MS,
  CERTIFICATE_TYPE,
  challengeProof,
  deviceCertificate,
  publicJwk,
} from '@conduit/protocol/network/identity';
import {
  signJws,
  verifyChallengeProof,
  verifyEngineRemoval,
  verifyRegistration,
} from '@conduit/protocol/network/verify';
import type { FastifyInstance } from 'fastify';
import { calculateJwkThumbprint, decodeJwt } from 'jose';
import type { CloudContext } from '../module';
import { check, Failure, hash, routes, secret, source } from './sessions';

export function announce(ctx: CloudContext, person: string, event: NetworkEvent) {
  for (const id of ctx.devicesOf(person)) ctx.notify(id, event);
}
export async function createSigner(data: string) {
  const path = join(data, 'signing.pem');
  if (!existsSync(path))
    writeFileSync(
      path,
      generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
        format: 'pem',
        type: 'pkcs8',
      }),
      { flag: 'wx', mode: 0o600 },
    );
  chmodSync(path, 0o600);
  const key = createPrivateKey(readFileSync(path)),
    jwk = publicJwk.parse(createPublicKey(key).export({ format: 'jwk' }));
  const kid = await calculateJwkThumbprint(jwk);
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    key.export({ format: 'jwk' }),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  return {
    keys: [{ ...jwk, kid }],
    sign: (typ: string, payload: unknown) => signJws(payload, typ, privateKey, kid),
  };
}
export type Signer = Awaited<ReturnType<typeof createSigner>>;
export function revoke(ctx: CloudContext, person: string, device: string) {
  networkTransaction(ctx.db, () => retire(ctx, person, device));
  ctx.notify(device, { t: 'signed-out' });
}
export function retire(ctx: CloudContext, person: string, device: string) {
  const { db } = ctx;
  check(
    db
      .prepare('UPDATE devices SET revoked=1 WHERE id=? AND person=? AND revoked=0')
      .run(device, person).changes,
  );
  db.prepare('DELETE FROM sessions WHERE device=?').run(device);
  db.prepare('DELETE FROM challenges WHERE device=?').run(device);
  db.prepare('DELETE FROM joins WHERE machine=?').run(device);
}
type Details = CloudBody<'POST devices'> | CloudBody<'POST join'>;
export function createDevices(ctx: CloudContext, origin: string, signer: Signer) {
  const { db, clock } = ctx;
  async function verify(details: Details) {
    check((await verifyRegistration(details, { origin, now: clock(), skew: CLOCK_SKEW_MS })).ok);
    for (const key of [details.sign, details.encrypt])
      try {
        createPublicKey({ key, format: 'jwk' });
      } catch {
        throw new Failure('invalid');
      }
  }
  function available(details: Details, person: string) {
    const current = owner(details);
    if (current && current.person !== person)
      throw new Failure('conflict', { owner: current.name });
  }
  function issue(id: string, person: string, details: Details) {
    const iat = clock();
    return signer.sign(
      CERTIFICATE_TYPE,
      deviceCertificate.parse({
        iss: origin,
        sub: id,
        person,
        kind: 'form' in details ? 'engine' : 'client',
        sign: details.sign,
        encrypt: details.encrypt,
        iat,
        exp: iat + CERTIFICATE_LIFETIME_MS,
        serial: randomUUID(),
      }),
    );
  }
  function owner(details: Details) {
    return db
      .prepare(
        'SELECT d.id,d.kind,d.person,p.name,d.details FROM devices d JOIN persons p ON p.id=d.person WHERE d.sign=? AND revoked=0',
      )
      .get(JSON.stringify(details.sign));
  }
  async function prepareEnrollment(person: string, details: Details, browser?: string | null) {
    const kind = 'form' in details ? 'engine' : 'client';
    available(details, person);
    const found = owner(details);
    const replace =
      found &&
      browser &&
      browser !== found.id &&
      db
        .prepare(
          'SELECT 1 FROM sessions a JOIN sessions b ON a.person=b.person WHERE a.browser=1 AND b.browser=1 AND a.device=? AND b.device=? AND a.person=?',
        )
        .get(browser, found.id, person);
    if (found) {
      check(
        found.person === person &&
          found.kind === kind &&
          JSON.stringify(JSON.parse(String(found.details)).encrypt) ===
            JSON.stringify(details.encrypt),
        'conflict',
      );
    }
    if (found && !replace) {
      const certificate = await issue(String(found.id), person, details);
      return () => {
        check(
          db
            .prepare('UPDATE devices SET certificate=? WHERE id=? AND revoked=0')
            .run(certificate, found.id).changes,
        );
        return { machine: String(found.id), certificate };
      };
    }
    for (const key of [details.sign, details.encrypt]) createPublicKey({ key, format: 'jwk' });
    const sign = JSON.stringify(details.sign);
    check(sign !== JSON.stringify(details.encrypt), 'invalid');
    const existing =
      browser &&
      db
        .prepare('SELECT id FROM devices WHERE id=? AND person=? AND sign IS NULL')
        .get(browser, person);
    const retired = replace && found ? String(found.id) : undefined;
    check(!retired || existing, 'conflict');
    const id = existing ? String(existing.id) : randomUUID();
    const certificate = await issue(id, person, details);
    return () => {
      if (retired) retire(ctx, person, retired);
      check(!owner(details), 'conflict');
      if (!existing) {
        const browserCount = Number(
          db.prepare('SELECT count(*) AS n FROM sessions WHERE person=? AND browser=1').get(person)
            ?.n,
        );
        check(ctx.devicesOf(person).length < (browserCount ? 50 : 49), 'limit');
        const now = clock();
        db.prepare('INSERT INTO devices(id,kind,person,seen,added) VALUES(?,?,?,?,?)').run(
          id,
          kind,
          person,
          now,
          kind === 'engine' ? now : null,
        );
      }
      check(
        db
          .prepare(
            'UPDATE devices SET sign=?,details=?,name=?,system=?,certificate=? WHERE id=? AND revoked=0 AND sign IS NULL',
          )
          .run(sign, JSON.stringify(details), details.name, details.system, certificate, id)
          .changes,
      );

      return { machine: id, certificate, retired };
    };
  }
  async function prove(proof: string, use: 'admission' | 'certificate', device?: string) {
    const payload = (() => {
      try {
        return challengeProof.parse(decodeJwt(proof));
      } catch {
        throw new Failure('invalid');
      }
    })();
    check(!device || device === payload.device, 'invalid');
    const live = db.prepare(
      'SELECT sign,person FROM devices WHERE id=? AND revoked=0 AND sign IS NOT NULL',
    );
    const owner = live.get(payload.device);
    check(owner);
    const row = db
      .prepare('SELECT device,nonce FROM challenges WHERE id=? AND expires>?')
      .get(payload.challenge, clock());
    check(row, 'expired');
    check(row.device === payload.device, 'invalid');
    const result = await verifyChallengeProof(proof, JSON.parse(String(owner.sign)), {
      challenge: payload.challenge,
      nonce: String(row.nonce),
      device: payload.device,
      origin,
      use,
    });
    check(result.ok, 'invalid');
    // Revocation and another answer can both race signature verification.
    check(live.get(payload.device));
    check(
      db.prepare('DELETE FROM challenges WHERE id=? AND expires>?').run(payload.challenge, clock())
        .changes,
      'expired',
    );
    return { device: payload.device, person: String(owner.person) };
  }
  return {
    verify,
    available,
    prepareEnrollment,
    owner,
    register(app: FastifyInstance) {
      const route = routes(app, ctx);
      route('GET keys', () => ({ keys: signer.keys }));
      route('POST devices', async ({ person, body, caller }) => {
        await verify(body);
        const save = await prepareEnrollment(person, body, caller.device);
        const saved = networkTransaction(db, save);
        const { certificate, machine } = saved;
        if ('retired' in saved && typeof saved.retired === 'string')
          ctx.notify(saved.retired, { t: 'signed-out' });
        announce(ctx, person, { t: 'device-signed-in', device: machine });
        return { certificate };
      });
      route('POST engine-removals', async ({ body }) => {
        const row = db
          .prepare("SELECT person,sign FROM devices WHERE id=? AND kind='engine'")
          .get(body.device);
        check(
          row &&
            (await verifyEngineRemoval(
              origin,
              body.device,
              body.proof,
              publicJwk.parse(JSON.parse(String(row.sign))),
            )),
        );
        // A retry after a lost response is a success. Device ids are never reissued.
        if (db.prepare('SELECT 1 FROM devices WHERE id=? AND revoked=0').get(body.device))
          revoke(ctx, String(row.person), body.device);
        return {};
      });
      route('DELETE engine', ({ person, caller }) => {
        check(caller.device);
        revoke(ctx, person, caller.device);
        return {};
      });
      route('DELETE devices/:id', ({ person, params }) => {
        revoke(ctx, person, params.id);
        return {};
      });
      route('POST challenges', ({ body, req }) => {
        const bucket = hash(source(req));
        check(
          db
            .prepare('SELECT 1 FROM devices WHERE id=? AND revoked=0 AND sign IS NOT NULL')
            .get(body.device),
        );
        const id = randomUUID(),
          nonce = secret(),
          expiresAt = clock() + 60000;
        check(
          Number(
            db
              .prepare(
                'SELECT count(*) AS n FROM challenges WHERE device=? AND source=? AND expires>?',
              )
              .get(body.device, bucket, clock())?.n,
          ) < 16,
          'limit',
        );
        db.prepare('INSERT INTO challenges VALUES(?,?,?,?,?)').run(
          id,
          body.device,
          nonce,
          expiresAt,
          bucket,
        );
        return { id, nonce, expiresAt };
      });
      route('POST devices/:id/certificate', async ({ body, params }) => {
        const { person } = await prove(body.proof, 'certificate', params.id);
        const row = db
          .prepare('SELECT details FROM devices WHERE id=? AND revoked=0')
          .get(params.id);
        check(row);
        const certificate = await issue(params.id, person, JSON.parse(String(row.details)));
        check(
          db
            .prepare('UPDATE devices SET certificate=? WHERE id=? AND revoked=0')
            .run(certificate, params.id).changes,
        );
        return { certificate };
      });
      route('POST admissions', async ({ body }) => {
        const { device, person } = await prove(body.proof, 'admission');
        const token = secret(),
          expiresAt = clock() + ADMISSION_LIFETIME_MS;
        db.prepare('INSERT INTO sessions VALUES(?,?,?,?,0,NULL)').run(
          hash(token),
          person,
          device,
          expiresAt,
        );
        return { token, expiresAt, device, person };
      });
    },
  };
}
export type Devices = ReturnType<typeof createDevices>;
