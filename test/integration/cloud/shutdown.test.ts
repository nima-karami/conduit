import { mkdtemp, rm } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { startCloud } from '../../../apps/cloud/main';

async function loopbackPort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === 'string') throw Error('Missing address');
  return address.port;
}

it('a connection that never asked for anything does not hold up a stop', async () => {
  const data = await mkdtemp(join(tmpdir(), 'cloud-stop-'));
  const port = await loopbackPort();
  const cloud = await startCloud({ origin: `http://127.0.0.1:${port}`, data, port, providers: {} });
  const silent = connect(port, '127.0.0.1');
  silent.on('error', () => {});
  onTestFinished(async () => {
    silent.destroy();
    await cloud.close();
    await rm(data, { recursive: true, force: true });
  });
  await new Promise<void>((resolve) => silent.once('connect', () => resolve()));
  // Accepted by the server, not only by the system.
  expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBeLessThan(500);
  const started = performance.now();
  await cloud.close();
  expect(performance.now() - started).toBeLessThan(3000);
}, 20_000);
