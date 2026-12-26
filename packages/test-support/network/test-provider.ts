import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

type User = { id: string; email: string; name: string; verified?: boolean };
export async function startTestProvider() {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const codes = new Map<string, { user: User; params: URLSearchParams }>();
  const tokens = new Map<string, User>();
  let user: User;
  const encode = (x: unknown) => Buffer.from(JSON.stringify(x)).toString('base64url');
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    res.setHeader('Content-Type', 'application/json');
    const json = (x: unknown) => res.end(JSON.stringify(x));
    const params = url.searchParams;
    if (url.pathname === '/authorize' && user) {
      const code = randomUUID();
      codes.set(code, { user, params });
      const callback = new URL(String(params.get('redirect_uri')));
      callback.searchParams.set('code', code);
      callback.searchParams.set('state', String(params.get('state')));
      res.writeHead(302, { Location: callback.href });
      res.end();
      return;
    }
    if (url.pathname === '/jwks') {
      json({ keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256' }] });
      return;
    }
    if (url.pathname === '/token') {
      let data = '';
      for await (const chunk of req) data += chunk;
      const form = new URLSearchParams(data),
        code = String(form.get('code')),
        entry = codes.get(code);
      codes.delete(code);
      if (
        entry &&
        entry.params.get('redirect_uri') === form.get('redirect_uri') &&
        entry.params.get('client_id') === form.get('client_id') &&
        entry.params.get('code_challenge') ===
          createHash('sha256')
            .update(String(form.get('code_verifier')))
            .digest('base64url')
      ) {
        const access_token = randomUUID(),
          u = entry.user;
        tokens.set(access_token, u);
        const iat = Math.floor(Date.now() / 1000);
        const payload =
          encode({ alg: 'RS256', kid: 'test' }) +
          '.' +
          encode({
            iss: issuer,
            sub: u.id,
            aud: form.get('client_id'),
            iat,
            exp: iat + 300,
            nonce: entry.params.get('nonce'),
            name: u.name,
            email: u.email,
            email_verified: u.verified !== false,
          });
        json({
          access_token,
          token_type: 'Bearer',
          ...(entry.params.get('nonce')
            ? {
                id_token:
                  payload +
                  '.' +
                  sign('sha256', Buffer.from(payload), key.privateKey).toString('base64url'),
              }
            : {}),
        });
        return;
      }
    }
    const u = tokens.get(req.headers.authorization?.slice(7) ?? '');
    if (u && url.pathname === '/user') {
      json({ id: u.id, name: u.name, login: u.id });
      return;
    }
    if (u && url.pathname === '/user/emails') {
      json([{ email: u.email, verified: u.verified !== false, primary: true }]);
      return;
    }
    res.statusCode = 400;
    json({ error: 'invalid_request' });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No provider address');
  const issuer = `http://127.0.0.1:${address.port}`;
  return {
    issuer,
    addUser(u: User) {
      user = u;
    },
    async close() {
      server.close();
      server.closeAllConnections();
      await once(server, 'close');
    },
  };
}
