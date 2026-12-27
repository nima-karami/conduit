import { networkTransaction } from '@conduit/node-support/database';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import * as oidc from 'openid-client';
import { z } from 'zod';
import { reportFault } from '../fault';
import type { CloudContext } from '../module';
import { createShares } from '../shares';
import { createPerson, type Mailer } from './accounts';
import { check, cookie, hash, secret, setCookie, source } from './sessions';
import { signIn } from './sign-in';
export type Providers = Partial<
  Record<'github' | 'google', { clientId: string; clientSecret: string; issuer?: string }>
>;
export function providers(
  app: FastifyInstance,
  ctx: CloudContext,
  options: { origin: string; providers: Providers; mailer?: Mailer },
) {
  const { db, clock } = ctx,
    { origin } = options;
  const returnPage = /^\/(?:invite\/[\w-]+|session\/[\w-]+\/[\w-]+|desktop\/[\w-]+|join\/[\w-]+)?$/;
  function browser(req: FastifyRequest) {
    return db
      .prepare(`SELECT s.person,s.providerAt FROM sessions s JOIN devices d ON s.device=d.id
      WHERE s.token=? AND s.browser=1 AND s.expires>? AND d.revoked=0`)
      .get(hash(cookie(req, 'session')), clock());
  }
  // Of the 10,000 flows, so filling them takes twenty sources; an office of 50 needs a tenth.
  const started = createShares(500, undefined, clock);
  for (const provider of ['github', 'google'] as const) {
    const setup = options.providers[provider];
    if (!setup) continue;
    const { issuer, clientId, clientSecret } = setup;
    const google = provider === 'google';
    if (
      issuer &&
      (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname) ||
        !/^http:\/\/127\.0\.0\.1:\d+$/.test(issuer))
    )
      throw Error('Invalid test issuer');
    const config = new oidc.Configuration(
      issuer
        ? {
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
          }
        : google
          ? {
              issuer: 'https://accounts.google.com',
              authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
              token_endpoint: 'https://oauth2.googleapis.com/token',
              jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
            }
          : {
              issuer: 'https://github.com/login/oauth',
              authorization_endpoint: 'https://github.com/login/oauth/authorize',
              token_endpoint: 'https://github.com/login/oauth/access_token',
            },
      clientId,
      clientSecret,
    );
    if (issuer) oidc.allowInsecureRequests(config);
    if (google) oidc.enableNonRepudiationChecks(config);
    const path = `/v2/auth/${provider}`;
    app.get(`${path}/start`, async (req, reply) => {
      const params = new URL(req.url, origin).searchParams;
      const target = params.get('return') ?? '/';
      const connect = params.has('connect');
      check(
        !connect || (params.getAll('connect').length === 1 && params.get('connect') === '1'),
        'invalid',
      );
      check(returnPage.test(target), 'invalid');
      check(
        Number(db.prepare("SELECT count(*) AS n FROM flows WHERE kind='oauth'").get()?.n) < 10000,
        'limit',
      );
      let person: string | null = null;
      if (connect) {
        const session = browser(req);
        if (!session) return reply.redirect('/sign-in?error=signed_out');
        if (Number(session.providerAt) <= clock() - 300000)
          return reply.redirect('/sign-in?error=no_access');
        person = String(session.person);
      }
      // The opaque state cookie names a one-use flow. Only the server can choose its person.
      check(started(source(req), 1, 600000), 'limit');
      const state = secret(),
        verifier = oidc.randomPKCECodeVerifier(),
        nonce = secret();
      db.prepare("INSERT INTO flows VALUES(?,'oauth',?,?,?)").run(
        hash(state),
        person,
        JSON.stringify({ verifier, nonce, provider, target }),
        clock() + 600000,
      );
      setCookie(reply, 'state', state);
      // Keep the local destination briefly beyond flow expiry, out of the provider URL.
      if (target !== '/') setCookie(reply, 'return', target, 900);
      else if (cookie(req, 'return')) setCookie(reply, 'return', '', 0);
      return reply.redirect(
        oidc.buildAuthorizationUrl(config, {
          redirect_uri: `${origin + path}/callback`,
          scope: google ? 'openid profile email' : 'read:user user:email',
          state,
          code_challenge: hash(verifier),
          code_challenge_method: 'S256',
          ...(google ? { nonce } : {}),
        }).href,
      );
    });
    app.get(`${path}/callback`, async (req, reply) => {
      const url = new URL(req.url, origin),
        state = cookie(req, 'state');
      const interrupted = (reason: string) => {
        const target = cookie(req, 'return');
        const suffix = returnPage.test(target) ? `&return=${encodeURIComponent(target)}` : '';
        return reply.redirect(`/sign-in?error=${reason}${suffix}`);
      };
      if (!state || url.searchParams.get('state') !== state) return interrupted('state');
      const row = db
        .prepare("DELETE FROM flows WHERE id=? AND kind='oauth' RETURNING person,value,expires")
        .get(hash(state));
      if (!row) return interrupted('expired');
      if (cookie(req, 'return')) setCookie(reply, 'return', '', 0);
      const flow = JSON.parse(String(row.value));
      check(flow.provider === provider, 'invalid');
      const failed = (reason: string) =>
        reply.redirect(`/sign-in?error=${reason}&return=${encodeURIComponent(flow.target)}`);
      if (Number(row.expires) <= clock()) return failed('expired');
      if (url.searchParams.has('error')) return failed('cancelled');
      const profileFor = async () => {
        const tokens = await oidc
          .authorizationCodeGrant(config, url, {
            pkceCodeVerifier: flow.verifier,
            expectedState: state,
            ...(google ? { expectedNonce: flow.nonce, idTokenExpected: true } : {}),
          })
          .catch((error) => {
            reportFault('sign_in', Object.assign(new Error(), { code: 'TOKEN_EXCHANGE' }));
            throw error;
          });
        async function github(endpoint: string) {
          try {
            const r = await fetch((issuer ?? 'https://api.github.com') + endpoint, {
              headers: { Authorization: `Bearer ${tokens.access_token}`, 'User-Agent': 'Conduit' },
              redirect: 'error',
              signal: AbortSignal.timeout(10000),
            });
            check(r.ok);
            return await r.json();
          } catch (error) {
            reportFault('sign_in', Object.assign(new Error(), { code: 'PROVIDER_API' }));
            throw error;
          }
        }
        const info = google
          ? tokens.claims()
          : z
              .object({
                id: z.union([z.number(), z.string()]),
                name: z.string().nullable(),
                login: z.string(),
                avatar_url: z.string().optional(),
              })
              .parse(await github('/user'));
        check(info);
        const profile =
          'login' in info && !google
            ? {
                subject: String(info.id),
                name: (typeof info.name === 'string' && info.name.trim()) || info.login,
                picture: info.avatar_url,
                email: z
                  .array(
                    z.object({ email: z.email(), verified: z.boolean(), primary: z.boolean() }),
                  )
                  .parse(await github('/user/emails'))
                  .find((x) => x.verified && x.primary)?.email,
              }
            : z
                .object({
                  sub: z.string(),
                  name: z.string().optional(),
                  picture: z.string().optional(),
                  email: z.email(),
                  email_verified: z.literal(true),
                })
                .transform((u) => ({
                  subject: u.sub,
                  name: u.name?.trim() || u.email.split('@')[0],
                  picture: u.picture,
                  email: u.email,
                }))
                .parse(info);
        return z
          .object({
            subject: z.string().min(1),
            name: z
              .string()
              .trim()
              .min(1)
              .transform((s) => s.slice(0, 80)),
            email: z.email().max(320).toLowerCase(),
            picture: z.url().max(2048).optional(),
          })
          .parse(profile);
      };
      const user = await profileFor().catch(() => null);
      if (!user) return failed('provider');
      const { subject } = user;
      const known = db
        .prepare('SELECT person FROM providers WHERE provider=? AND subject=?')
        .get(provider, subject);
      const existing = db.prepare('SELECT id FROM persons WHERE email=?').get(user.email);
      if (row.person !== null) {
        // Recheck after the provider round trip, immediately before the synchronous insert.
        const session = browser(req);
        if (!session || session.person !== row.person) return failed('signed_out');
        if (Number(session.providerAt) <= clock() - 300000) return failed('no_access');
        if (known)
          return known.person === row.person ? reply.redirect(flow.target) : failed('conflict');
        if (existing && existing.id !== row.person) return failed('conflict');
        const added = db
          .prepare('INSERT INTO providers VALUES(?,?,?) ON CONFLICT DO NOTHING')
          .run(provider, subject, row.person);
        return added.changes ? reply.redirect(flow.target) : failed('conflict');
      }
      // A secondary provider may have a different email. Keep the original contact address.
      if (
        known &&
        !existing &&
        db
          .prepare('SELECT provider FROM providers WHERE person=? ORDER BY rowid LIMIT 1')
          .get(known.person)?.provider === provider
      )
        db.prepare('UPDATE persons SET email=? WHERE id=?').run(user.email, known.person);
      if (!known && existing) {
        if (
          db
            .prepare('SELECT 1 FROM providers WHERE person=? AND provider=?')
            .get(existing.id, provider)
        )
          return failed('already-linked');
        const first = db.prepare('SELECT provider FROM providers WHERE person=?').get(existing.id);
        const link = secret();
        db.prepare("INSERT INTO flows VALUES(?,'link',?,?,?)").run(
          hash(link),
          existing.id,
          JSON.stringify({ subject, provider }),
          clock() + 600000,
        );
        setCookie(reply, 'link', link);
        return reply.redirect(
          `/?prove=${first?.provider}&return=${encodeURIComponent(flow.target)}`,
        );
      }
      const person = known
        ? String(known.person)
        : networkTransaction(db, () => {
            const id = createPerson(ctx, user);
            db.prepare('INSERT INTO providers VALUES(?,?,?)').run(provider, subject, id);
            return id;
          });
      signIn(ctx, person, req, reply, options.mailer, true);
      return reply.redirect(flow.target);
    });
  }
}
