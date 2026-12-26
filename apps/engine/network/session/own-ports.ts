import type { Server } from 'node:net';

// Multiple interfaces may share a port. Each listener releases only its own reservation.
const listening = new Map<number, Set<Server>>();
export function protectListener(server: Server) {
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Expected a listening TCP server');
  const { port } = address;
  const group = listening.get(port) ?? new Set<Server>();
  if (group.has(server)) return;
  group.add(server);
  listening.set(port, group);
  server.once('close', () => {
    group.delete(server);
    if (!group.size) listening.delete(port);
  });
}
export function isEnginePort(port: number) {
  return listening.has(port);
}
