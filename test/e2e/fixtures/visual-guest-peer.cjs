const { existsSync } = require('node:fs');
const tls = require('node:tls');

const faultFile = process.env.CONDUIT_VISUAL_GUEST_IDENTITY_BREAK;
if (faultFile && process.argv[1]?.replaceAll('\\', '/').endsWith('/server/main.js')) {
  const connect = tls.connect;
  let sent = false;
  tls.connect = (...options) => {
    const socket = connect(...options);
    const write = socket.write.bind(socket);
    socket.write = (chunk, ...args) => {
      // Use the disposable peer's authenticated connection so the real host owns the banner state.
      if (
        !sent &&
        existsSync(faultFile) &&
        Buffer.isBuffer(chunk) &&
        chunk.length >= 4 &&
        chunk.readUInt32BE(0) === chunk.length - 4
      ) {
        const payload = Buffer.from(JSON.stringify({ t: 'bye', reason: 'identity-changed' }));
        const packet = Buffer.alloc(4 + payload.length);
        packet.writeUInt32BE(payload.length, 0);
        payload.copy(packet, 4);
        sent = true;
        return write(packet, ...args);
      }
      return write(chunk, ...args);
    };
    return socket;
  };
}
