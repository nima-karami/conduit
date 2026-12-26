import { expect, it, vi } from 'vitest';
import { hash } from '../../../apps/cloud/identity/sessions';
import { createFixture } from './network-fixture';

it('keeps a local return page on state mismatch and after flow cleanup', async () => {
  const f = await createFixture({
    providers: { github: { clientId: 'example', clientSecret: 'unused' } },
  });
  try {
    const { app, ctx, origin } = f;
    const home = await app.inject({
      url: '/v2/auth/github/start',
      headers: { host: 'cloud.test' },
    });
    expect(home.cookies.map((c) => c.name)).toEqual(['__Host-state']);
    const target = '/invite/example';
    const start = await app.inject({
      url: `/v2/auth/github/start?return=${target}`,
      headers: { host: 'cloud.test' },
    });
    const state = start.cookies.find((c) => c.name === '__Host-state')?.value;
    expect(state).toBeTruthy();
    const cookie = start.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    async function callback(value: string, cookies = cookie) {
      const reply = await app.inject({
        url: `/v2/auth/github/callback?state=${value}&error=denied`,
        headers: { host: 'cloud.test', cookie: cookies },
      });
      return new URL(String(reply.headers.location), origin).searchParams;
    }
    expect((await callback('other')).get('return')).toBe(target);
    expect((await callback(String(state))).get('error')).toBe('cancelled');
    expect(
      ctx.db.prepare("SELECT 1 FROM flows WHERE kind='oauth' AND id=?").get(hash(String(state))),
    ).toBeUndefined();
    const retry = await callback(String(state));
    expect(retry.get('error')).toBe('expired');
    expect(retry.get('return')).toBe(target);
    expect((await callback('bad', '__Host-return=//other.example')).get('return')).toBeNull();
  } finally {
    await f.close();
  }
});
// The stand-in provider names itself, so only GitHub's own issuer and answers can show this.
it('accepts a sign-in the way GitHub itself answers it', async () => {
  const f = await createFixture({
    providers: { github: { clientId: 'example', clientSecret: 'unused' } },
  });
  const answers: Record<string, unknown> = {
    'https://github.com/login/oauth/access_token': {
      access_token: 'example',
      token_type: 'bearer',
      scope: 'read:user,user:email',
    },
    'https://api.github.com/user': { id: 7, login: 'sam', name: null },
    'https://api.github.com/user/emails': [
      { email: 'sam@example.com', verified: true, primary: true, visibility: null },
    ],
  };
  vi.stubGlobal('fetch', async (url: string | URL) => Response.json(answers[String(url)]));
  try {
    const { app, ctx } = f;
    const start = await app.inject({
      url: '/v2/auth/github/start',
      headers: { host: 'cloud.test' },
    });
    const state = start.cookies.find((c) => c.name === '__Host-state')?.value;
    const query = new URLSearchParams({
      code: 'example',
      state: String(state),
      iss: 'https://github.com/login/oauth',
    });
    const done = await app.inject({
      url: `/v2/auth/github/callback?${query}`,
      headers: { host: 'cloud.test', cookie: `__Host-state=${state}` },
    });
    expect(done.headers.location).not.toContain('error');
    expect(ctx.db.prepare("SELECT 1 FROM providers WHERE subject='7'").get()).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
    await f.close();
  }
});
it('excludes only passkeys already on the current account when adding one', async () => {
  const f = await createFixture();
  try {
    const { a, b, app, ctx, origin } = f;
    ctx.db
      .prepare('UPDATE sessions SET browser=1,providerAt=? WHERE token=?')
      .run(ctx.clock(), hash(a.token));
    for (const person of [a, b])
      ctx.db
        .prepare("INSERT INTO passkeys VALUES(?,?,'Touch',?,NULL,0)")
        .run(person.device, person.id, ctx.clock());
    const res = await app.inject({
      method: 'POST',
      url: '/v2/passkeys/options',
      headers: { host: 'cloud.test', origin, cookie: `__Host-session=${a.token}` },
      payload: {},
    });
    expect(res.json().value.excludeCredentials).toEqual([{ id: a.device, type: 'public-key' }]);
  } finally {
    await f.close();
  }
});
