import { Duplex } from 'node:stream';
import type { WebSocket } from 'ws';

const MiB = 1024 * 1024;
export function createRelayOutput(perSocket = 16 * MiB, capacity = 128 * MiB) {
  const queues = new Map<WebSocket, number>();
  let total = 0;
  let sentBytes = 0;
  function forget(socket: WebSocket) {
    total -= queues.get(socket) ?? 0;
    queues.delete(socket);
  }
  function drop(socket: WebSocket) {
    forget(socket);
    socket.terminate();
  }
  function reserve(socket: WebSocket, size: number) {
    const queued = queues.get(socket);
    if (queued === undefined) return false;
    if (queued + size > perSocket) {
      drop(socket);
      return false;
    }
    queues.set(socket, queued + size);
    total += size;
    // At the shared limit shed the largest backlog, even when a small write hit the limit.
    if (total > capacity) {
      let largest = socket;
      for (const [other, bytes] of queues) if (bytes > (queues.get(largest) ?? 0)) largest = other;
      drop(largest);
    }
    return queues.has(socket);
  }
  const attach = (socket: WebSocket, progress?: () => void, sent?: (chunk: Buffer) => void) => {
    queues.set(socket, 0);
    // Release the broker as soon as the bounded queue accepts a write. Only the
    // transport callback releases the bytes, including writes still waiting in Node.
    const stream = new Duplex({
      read() {
        socket.resume();
      },
      write(chunk: Buffer, _encoding, done) {
        const size = chunk.length + 128;
        if (reserve(socket, size)) {
          socket.send(chunk, (error) => {
            if (error) stream.destroy(error);
            else {
              sentBytes += chunk.length;
              progress?.();
              sent?.(chunk);
            }
            const queued = queues.get(socket);
            if (queued === undefined) return;
            queues.set(socket, queued - size);
            total -= size;
          });
        }
        done();
      },
      destroy(error, done) {
        forget(socket);
        if (socket.readyState !== socket.CLOSED) socket.terminate();
        done(error);
      },
    });
    socket.on('message', (chunk) => {
      if (!stream.push(chunk)) socket.pause();
    });
    socket.on('error', (error) => stream.destroy(error));
    socket.once('close', () => stream.destroy());
    return stream;
  };
  return Object.assign(attach, {
    /** What was really sent since the last call. */
    takeSentBytes() {
      const bytes = sentBytes;
      sentBytes = 0;
      return bytes;
    },
  });
}
