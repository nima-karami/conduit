// Emulate discovery of preinstalled profiles. Only the SSH transport is substituted.
const { spawn } = require('node:child_process');
const { existsSync, readFileSync, watchFile, unwatchFile } = require('node:fs');
const [map, main, version, ...args] = process.argv.slice(2);
const [target, command] = args.slice(args.indexOf('--') + 1);
const peer = JSON.parse(readFileSync(map, 'utf8'))[target];
const result = (value) => console.log(`CONDUIT_RESULT ${JSON.stringify(value)}`);
if (!peer) {
  process.stderr.write(`Unknown fixture target: ${target}`);
  process.exit(1);
}
if (command.includes('CONDUIT_FAMILY_')) console.log('CONDUIT_FAMILY_2_%OS%_');
else if (command.includes('--ensure-server')) result({ ok: true, version, survivesLogout: false });
else if (!command.includes('--link-stdio')) {
  result({
    ok: true,
    os: 'linux',
    arch: 'x64',
    home: peer.userData,
    userData: peer.userData,
    freeBytes: 1e9,
    kup: null,
    linger: null,
    systemdRun: false,
    installed: [version],
    recorded: { version, linkMajor: 1 },
    agents: [],
  });
} else {
  const child = spawn(process.execPath, [main, '--link-stdio', '--user-data', peer.userData], {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const encode = (value) => {
    const body = Buffer.from(JSON.stringify(value));
    const size = Buffer.alloc(4);
    size.writeUInt32BE(body.length);
    return Buffer.concat([size, body]);
  };
  process.stdin.pipe(child.stdin);
  if (peer.old) {
    let buffered = Buffer.alloc(0);
    child.stdout.on('data', function hello(chunk) {
      buffered = Buffer.concat([buffered, chunk]);
      if (buffered.length < 4) return;
      const size = buffered.readUInt32BE();
      if (buffered.length < size + 4) return;
      const first = JSON.parse(buffered.subarray(4, size + 4));
      first.protocol.minor = 12;
      process.stdout.write(Buffer.concat([encode(first), buffered.subarray(size + 4)]));
      child.stdout.off('data', hello);
      child.stdout.pipe(process.stdout);
    });
  } else child.stdout.pipe(process.stdout);

  if (peer.inject)
    watchFile(peer.inject, { interval: 25 }, () => {
      if (!existsSync(peer.inject)) return;
      const sessionId = readFileSync(peer.inject, 'utf8').trim();
      process.stdout.write(
        encode({
          t: 'fs.req',
          id: 'direction-check',
          op: 'stat',
          sessionId,
          path: '/fixture/absent',
        }),
      );
      unwatchFile(peer.inject);
    });
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => child.kill());
  child.stdin.on('error', (error) => {
    if (error.code !== 'EPIPE') throw error;
  });
  child.on('error', (error) => {
    process.stderr.write(String(error));
    process.exit(1);
  });
  child.on('exit', (code) => process.exit(code ?? 1));
}
