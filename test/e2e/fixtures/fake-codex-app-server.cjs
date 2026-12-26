// The part of `codex app-server --listen unix://…` that Conduit waits for before it starts Codex's
// own screen: a websocket on that socket which answers every request.
const { createHash } = require('node:crypto');
const { createServer } = require('node:http');

const path = process.argv[process.argv.indexOf('--listen') + 1].slice('unix://'.length);
const server = createServer();
server.on('upgrade', (request, socket) => {
  const accept = createHash('sha1')
    .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  socket.on('error', () => socket.destroy());
  let held = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    held = Buffer.concat([held, chunk]);
    while (held.length >= 6) {
      const short = held[1] & 0x7f;
      const start = short === 126 ? 4 : 2;
      if (held.length < start) return;
      const length = short === 126 ? held.readUInt16BE(2) : short;
      if (held.length < start + 4 + length) return;
      const mask = held.subarray(start, start + 4);
      const body = Buffer.from(held.subarray(start + 4, start + 4 + length));
      for (let index = 0; index < body.length; index++) body[index] ^= mask[index % 4];
      const opcode = held[0] & 0x0f;
      held = held.subarray(start + 4 + length);
      if (opcode === 8) return socket.end();
      if (opcode !== 1) continue;
      const { id } = JSON.parse(body);
      if (id === undefined) continue;
      const reply = Buffer.from(JSON.stringify({ id, result: { data: [] } }));
      socket.write(Buffer.concat([Buffer.from([0x81, reply.length]), reply]));
    }
  });
});
server.listen(path);
