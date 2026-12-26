import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { c2Auth } from '../c2-auth.mjs';
import { C2 } from '../c2-peer.mjs';
import { REPO } from '../harness.mjs';
import { SERVER_PROTOCOL_GENERATION, teardownNames } from '../harness-server-teardown.mjs';

const { version } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));

/** This profile's engine, over a connection of the test's own. */
async function hello(userData) {
  const { serverEndpoint } = teardownNames(userData, process.platform, tmpdir());
  const c2 = await C2.open(serverEndpoint);
  const engine = await c2.call('hello', {
    appVersion: version,
    generation: SERVER_PROTOCOL_GENERATION,
    auth: c2Auth(userData),
  });
  return { c2, engine };
}

/** Language servers run below the engine, not below the app. */
export async function enginePid(userData) {
  const { c2, engine } = await hello(userData);
  c2.socket.destroy();
  return engine.pid;
}

/** Resolves once the old engine let go of the connection. The app starts the next one. */
export async function restartEngine(userData) {
  const { c2 } = await hello(userData);
  const closed = new Promise((resolve) => c2.socket.once('close', resolve));
  // It may drop the connection before it answers, which arrives here as a rejection.
  c2.call('server.restart', { reason: 'user' }).catch(() => {});
  await closed;
}
