import { EventEmitter, once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { createRelayOutput } from './relay-output';

it('sheds the largest backlog at the shared limit and reclaims its allowance', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const output = createRelayOutput(4096, 5000);
  const sockets: WebSocket[] = [];
  try {
    await once(server, 'listening');
    const address = server.address();
    if (typeof address === 'string' || !address) throw Error('Expected a local port');
    const { port } = address;
    async function stall() {
      const accepted = new Promise<WebSocket>((resolve) => server.once('connection', resolve));
      const client = new WebSocket(`ws://127.0.0.1:${port}`);
      sockets.push(client);
      await once(client, 'open');
      const socket = await accepted;
      vi.spyOn(socket, 'send').mockImplementation(() => {});
      return { stream: output(socket), closed: vi.spyOn(socket, 'terminate') };
    }
    const large = await stall(),
      small = await stall();
    // Payloads fit in 5000 bytes. The 128 bytes reserved per write put them over.
    large.stream.write(Buffer.alloc(3300));
    small.stream.write(Buffer.alloc(1600));
    expect(large.closed).toHaveBeenCalledOnce();
    small.stream.write(Buffer.alloc(1500));
    expect(small.closed).not.toHaveBeenCalled();
  } finally {
    for (const socket of sockets) socket.terminate();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it('counts the bytes that were sent once, and not those dropped with a connection', () => {
  const output = createRelayOutput();
  const done: ((error?: Error) => void)[] = [];
  const socket = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN,
    CLOSED: WebSocket.CLOSED,
    send: (_chunk: Buffer, callback: (error?: Error) => void) => void done.push(callback),
    resume() {},
    pause() {},
    terminate() {},
  });
  const stream = output(socket as unknown as WebSocket);
  stream.write(Buffer.alloc(300));
  stream.write(Buffer.alloc(500));
  expect(output.takeSentBytes()).toBe(0);
  done[0]();
  expect(output.takeSentBytes()).toBe(300);
  expect(output.takeSentBytes()).toBe(0);
  stream.destroy();
  done[1](new Error('closed'));
  expect(output.takeSentBytes()).toBe(0);
});
