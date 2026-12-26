import { once } from 'node:events';
import { createServer } from 'node:net';
import { expect, it, vi } from 'vitest';
import { createLocalhost } from './localhost';
import { isEnginePort, protectListener } from './own-ports';

it('an Engine listener is unavailable to the localhost proxy until the listener closes', async ({
  onTestFinished,
}) => {
  const server = createServer();
  onTestFinished(() => {
    if (server.listening) server.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  protectListener(server);
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No port');
  const { port } = address;
  expect(isEnginePort(port)).toBe(true);
  const close = vi.fn();
  const proxy = createLocalhost({ name: `abc/${port}`, send: vi.fn(), close }, () => false);
  onTestFinished(() => proxy.dispose(null));
  await proxy.handle(
    { kind: 'localhost', body: { t: 'http', method: 'GET', headers: {}, path: '/', id: 'x' } },
    { via: 'client', device: crypto.randomUUID(), person: crypto.randomUUID() },
  );
  expect(close).toHaveBeenCalledWith('no_access');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(isEnginePort(port)).toBe(false);
});
