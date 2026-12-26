import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
export async function startMailSink() {
  const messages: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.write('220 localhost SMTP\r\n');
    let buffer = '',
      message: string | null = null;
    socket.setEncoding('utf8').on('data', (chunk) => {
      buffer += chunk;
      while (buffer.includes('\r\n')) {
        const end = buffer.indexOf('\r\n'),
          line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (message !== null) {
          if (line !== '.') {
            message += `${line.replace(/^\.\./, '.')}\r\n`;
            continue;
          }
          messages.push(message);
          message = null;
        } else if (line === 'DATA') {
          message = '';
          socket.write('354 Send message\r\n');
          continue;
        } else if (line === 'QUIT') {
          socket.end('221 Bye\r\n');
          return;
        }
        socket.write('250 OK\r\n');
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('No mail address');
  return {
    smtpUrl: `smtp://127.0.0.1:${addr.port}`,
    messages: () => messages.slice(),
    async close() {
      server.close();
      for (const socket of sockets) socket.destroy();
      await once(server, 'close');
    },
  };
}
