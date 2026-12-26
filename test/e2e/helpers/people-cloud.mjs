import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { REPO } from '../harness.mjs';

// The small relay fixture has no invites or roles. Run the Cloud with the repository's
// loopback provider so membership and revocation use the same code as the application.
export async function peopleCloud(
  dir,
  web,
  providerName = 'github',
  bothProviders = false,
  installerDir,
  /** An HTTPS front that is the Cloud's origin and passes on to it (secure-front.mjs). */
  front,
) {
  const outfile = join(dir, 'people-cloud.mjs');
  await build({
    stdin: {
      contents:
        "export {startCloud} from './apps/cloud/main.ts'; export {createLibraryModule} from './apps/cloud/library/module.ts'; export {startTestProvider} from './packages/test-support/network/test-provider.ts';",
      resolveDir: REPO,
      loader: 'ts',
    },
    platform: 'node',
    format: 'esm',
    target: 'node22',
    bundle: true,
    outfile,
    banner: {
      js: "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);",
    },
  });
  const { startCloud, createLibraryModule, startTestProvider } = await import(
    pathToFileURL(outfile).href
  );
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  const origin = front?.origin ?? `http://${web ? 'localhost' : '127.0.0.1'}:${port}`;
  await new Promise((resolve) => socket.close(resolve));
  const provider = await startTestProvider();
  let server;
  try {
    const config = { issuer: provider.issuer, clientId: 'client', clientSecret: 'secret' };
    server = await startCloud({
      origin,
      port,
      data: join(dir, 'cloud-data'),
      installerDir,
      providers: bothProviders ? { github: config, google: config } : { [providerName]: config },
      modules: web ? [createLibraryModule, web] : [createLibraryModule],
    });
    front?.deploy(port);
    const host = new URL(origin).host;
    const sessions = new Map();
    return {
      origin,
      provider: provider.issuer,
      prepareUser(name) {
        const email = `${name.toLowerCase()}@example.test`;
        provider.addUser({ id: email, email, name, verified: true });
      },
      async person(name) {
        this.prepareUser(name);
        const get = (url, cookie = '') =>
          server.app.inject({ url, headers: { host, origin, cookie } });
        const start = await get(`/v2/auth/${providerName}/start?return=/`);
        const auth = new URL(start.headers.location, origin);
        assert.equal(auth.origin, provider.issuer);
        const response = await fetch(auth, {
          redirect: 'manual',
          signal: AbortSignal.timeout(10000),
        });
        const callback = new URL(response.headers.get('location'));
        assert.equal(callback.origin, origin);
        const take = (reply, key) => {
          const entry = reply.cookies.findLast((c) => c.name === key);
          assert(entry?.value, `Expected ${key} from the local provider flow`);
          return `${entry.name}=${entry.value}`;
        };
        const approved = await get(
          callback.pathname + callback.search,
          take(start, '__Host-state'),
        );
        const cookie = take(approved, '__Host-session');
        const account = (await get('/v2/account', cookie)).json();
        assert(account.ok);
        const { id, owned } = account.value;
        sessions.set(id, cookie);
        return { name, id, network: owned[0].id };
      },
      signIn: (id) => sessions.get(id),
      async close() {
        try {
          front?.close();
          await server.close();
        } finally {
          await provider.close();
        }
      },
    };
  } catch (error) {
    await server?.close();
    await provider.close();
    front?.close();
    throw error;
  }
}
