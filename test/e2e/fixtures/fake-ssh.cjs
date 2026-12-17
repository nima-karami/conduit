#!/usr/bin/env node
// CommonJS on purpose: spawned by path from e2e and unit tests, and the e2e fixtures glob is cjs.
// Test-only stand-in for the system ssh. It takes the ssh argv that sshArgv builds, runs the
// POSIX-quoted remote command locally with stdio inherited, and so needs no shell or sshd.

const { spawn } = require('node:child_process');
const { appendFileSync, existsSync, readFileSync, unlinkSync } = require('node:fs');
const { Transform } = require('node:stream');

const faultFile = process.env.FAKE_SSH_FAIL_FILE;
const failText =
  faultFile && existsSync(faultFile) ? readFileSync(faultFile, 'utf8') : process.env.FAKE_SSH_FAIL;
if (failText === 'visual-older-peer') {
  let pending = Buffer.alloc(0);
  process.stdin.on('data', function onHello(chunk) {
    pending = Buffer.concat([pending, chunk]);
    if (pending.length < 4) return;
    const size = pending.readUInt32BE(0);
    if (pending.length < size + 4) return;
    process.stdin.off('data', onHello);
    const hello = JSON.parse(pending.subarray(4, 4 + size));
    const body = Buffer.from(
      JSON.stringify({ ...hello, protocol: { ...hello.protocol, minor: 0 } }),
    );
    const reply = Buffer.alloc(4 + body.length);
    reply.writeUInt32BE(body.length, 0);
    body.copy(reply, 4);
    process.stdout.write(reply, () => process.exit(0));
  });
} else if (failText !== undefined) {
  process.stderr.write(`${failText}\n`);
  process.exit(255);
}

// Parses exactly what posixQuote produces: single-quoted segments, with `'\''` as an escaped quote.
function parseRemote(text) {
  const out = [];
  let current = '';
  let inToken = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "'") {
      const close = text.indexOf("'", i + 1);
      if (close < 0) throw new Error('unterminated quote');
      current += text.slice(i + 1, close);
      inToken = true;
      i = close + 1;
    } else if (c === '\\') {
      current += text[i + 1] ?? '';
      inToken = true;
      i += 2;
    } else if (c === ' ') {
      if (inToken) out.push(current);
      current = '';
      inToken = false;
      i += 1;
    } else {
      current += c;
      inToken = true;
      i += 1;
    }
  }
  if (inToken) out.push(current);
  return out;
}

// A remote string that is not a POSIX-quoted argv (the bootstrap's sh scripts, or a plain command
// line) runs through the platform shell, as sshd does. Requoting the parse proves it is exact.
function posixArgvOf(text) {
  let parsed;
  try {
    parsed = parseRemote(text);
  } catch {
    return null;
  }
  const requoted = parsed.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ');
  return requoted === text && parsed.length > 0 ? parsed : null;
}

if (failText !== 'visual-older-peer') runRemote();

function runRemote() {
  const argv = process.argv.slice(2);
  const dashdash = argv.indexOf('--');
  if (dashdash < 0 || argv.length !== dashdash + 3) {
    process.stderr.write('fake-ssh: expected options, --, target, remote command\n');
    process.exit(2);
  }

  const remoteText = argv[dashdash + 2];
  const posixArgv = posixArgvOf(remoteText);
  // A scenario that needs a remote with none of this machine's CLIs points HOME at an empty dir: the
  // probe reads ~/.local/bin, where the installers put them.
  const remoteEnv =
    process.env.FAKE_SSH_HOME === undefined
      ? process.env
      : { ...process.env, HOME: process.env.FAKE_SSH_HOME };
  const minor11 = process.env.FAKE_SSH_LINK_MINOR_11 === '1' && posixArgv?.includes('--link-stdio');
  const dropReplyPath = process.env.FAKE_SSH_DROP_AGENT_REPLY_FILE;
  const dropReply = dropReplyPath && posixArgv?.includes('--link-stdio');
  const child = posixArgv
    ? spawn(posixArgv[0], posixArgv.slice(1), {
        stdio: minor11 || dropReply ? ['pipe', 'pipe', 'inherit'] : 'inherit',
        windowsHide: true,
        env: remoteEnv,
      })
    : process.platform === 'win32'
      ? spawn('cmd.exe', ['/d', '/s', '/c', `"${remoteText}"`], {
          stdio: 'inherit',
          windowsHide: true,
          windowsVerbatimArguments: true,
          env: remoteEnv,
        })
      : spawn('/bin/sh', ['-c', remoteText], {
          stdio: 'inherit',
          windowsHide: true,
          env: remoteEnv,
        });
  if (minor11) {
    process.stdin.pipe(minor11Hello()).pipe(child.stdin);
    child.stdout.pipe(minor11Hello()).pipe(process.stdout);
  } else if (dropReply) {
    process.stdin.pipe(child.stdin);
    child.stdout.pipe(dropAgentReply(dropReplyPath, () => child.kill())).pipe(process.stdout);
  }
  const pidLine = `fake-ssh: pid ${child.pid}\n`;
  process.stderr.write(pidLine);
  // A scenario reads child pids from this file, so it needs no shell to redirect stderr.
  if (process.env.FAKE_SSH_STDERR_LOG) appendFileSync(process.env.FAKE_SSH_STDERR_LOG, pidLine);

  // Signals to the stand-in reach the command it runs, so a test that kills the ssh child does not
  // leave the remote command orphaned.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(signal, () => child.kill(signal));
  }
  child.on('error', (error) => {
    process.stderr.write(`fake-ssh: ${error.message}\n`);
    process.exit(127);
  });
  child.on('exit', (code) => process.exit(code ?? 1));
}

// Keep the real authenticated transport and make both peers negotiate the legacy size frames.
function minor11Hello() {
  let buffered = Buffer.alloc(0);
  let done = false;
  return new Transform({
    transform(chunk, _encoding, callback) {
      if (done) return callback(null, chunk);
      buffered = Buffer.concat([buffered, chunk]);
      if (buffered.length < 4) return callback();
      const length = buffered.readUInt32BE(0);
      if (buffered.length < length + 4) return callback();
      try {
        const hello = JSON.parse(buffered.subarray(4, length + 4));
        if (hello.t !== 'hello') throw new Error('expected an SSH hello frame');
        const body = Buffer.from(
          JSON.stringify({ ...hello, protocol: { ...hello.protocol, minor: 11 } }),
        );
        const header = Buffer.alloc(4);
        header.writeUInt32BE(body.length);
        const output = Buffer.concat([header, body, buffered.subarray(length + 4)]);
        done = true;
        buffered = Buffer.alloc(0);
        callback(null, output);
      } catch (error) {
        callback(error);
      }
    },
  });
}

// Cut this fixture's SSH stream after the peer has successfully acted, before the reply reaches A.
function dropAgentReply(file, disconnect) {
  let buffered = Buffer.alloc(0);
  let dropped = false;
  return new Transform({
    transform(chunk, _encoding, callback) {
      if (dropped) return callback();
      buffered = Buffer.concat([buffered, chunk]);
      try {
        while (buffered.length >= 4) {
          const length = buffered.readUInt32BE(0);
          if (buffered.length < length + 4) break;
          const wire = buffered.subarray(0, length + 4);
          buffered = buffered.subarray(length + 4);
          if (existsSync(file)) {
            const frame = JSON.parse(wire.subarray(4));
            if (
              frame.t === 'agent.res' &&
              frame.ok &&
              frame.result.op === readFileSync(file, 'utf8')
            ) {
              unlinkSync(file);
              dropped = true;
              disconnect();
              return callback();
            }
          }
          this.push(wire);
        }
        callback();
      } catch (error) {
        callback(error);
      }
    },
  });
}
