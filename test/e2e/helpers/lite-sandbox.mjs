import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { pollUntil } from '../harness.mjs';

export const shellWord = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
const programs = [
  'bash',
  'cat',
  'cp',
  'curl',
  'dash',
  'dirname',
  'env',
  'grep',
  'gzip',
  'id',
  'mkdir',
  'mktemp',
  'ps',
  'readlink',
  'realpath',
  'rm',
  'sha256sum',
  'sleep',
  'tar',
  'uname',
];

export function liteSandbox(root, origin, downloads, run) {
  const hostHome = realpathSync(homedir());
  const fixture = realpathSync(root);
  assert(
    relative(hostHome, fixture).startsWith('../'),
    'The Lite fixture must be outside the real home',
  );
  const home = join(fixture, 'home');
  const temp = join(fixture, `tmp-${run}`);
  const runtime = join(fixture, `runtime-${run}`);
  const vars = {
    HOME: home,
    USER: 'cg2',
    LOGNAME: 'cg2',
    TMPDIR: temp,
    SHELL: '/bin/sh',
    PATH: `${join(home, '.local/bin')}:/usr/bin`,
    XDG_CONFIG_HOME: join(fixture, 'config'),
    XDG_DATA_HOME: join(fixture, 'data'),
    XDG_STATE_HOME: join(fixture, 'state'),
    XDG_CACHE_HOME: join(fixture, 'cache'),
    XDG_RUNTIME_DIR: runtime,
    CONDUIT_LITE_DRY_RUN: '1',
    CONDUIT_LITE_DOWNLOAD: downloads,
    CONDUIT_TEST_CLOUD: origin,
    CONDUIT_E2E: '1',
    CONDUIT_E2E_LITE_MANIFEST: join(fixture, 'lite-offer.json'),
    NODE_USE_ENV_PROXY: '1',
    NO_PROXY: 'localhost,127.0.0.1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
  };
  for (const directory of [
    home,
    temp,
    runtime,
    join(fixture, 'linger'),
    ...Object.entries(vars)
      .filter(([key]) => key.startsWith('XDG_'))
      .map(([, value]) => value),
  ]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    assert(!relative(fixture, realpathSync(directory)).startsWith('..'));
  }
  const passwd = join(fixture, 'passwd');
  const group = join(fixture, 'group');
  const hosts = join(fixture, 'hosts');
  writeFileSync(passwd, `cg2:x:${process.getuid()}:${process.getgid()}:CG2:${home}:/bin/sh\n`);
  writeFileSync(group, `cg2:x:${process.getgid()}:\n`);
  writeFileSync(hosts, '127.0.0.1 localhost\n::1 localhost\n');
  for (const item of Object.values(vars).filter((value) => value.startsWith(fixture)))
    assert(!item.startsWith(`${hostHome}/`));

  const child = spawn(
    '/usr/bin/bwrap',
    [
      '--unshare-user',
      '--unshare-pid',
      '--unshare-ipc',
      '--unshare-uts',
      '--hostname',
      'cg2-lite',
      '--die-with-parent',
      '--clearenv',
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--tmpfs',
      '/run',
      '--tmpfs',
      '/tmp',
      '--ro-bind',
      '/usr/lib',
      '/usr/lib',
      '--ro-bind',
      '/usr/lib64',
      '/usr/lib64',
      '--ro-bind',
      '/usr/share',
      '/usr/share',
      '--symlink',
      'usr/lib',
      '/lib',
      '--symlink',
      'usr/lib64',
      '/lib64',
      '--symlink',
      'usr/bin',
      '/bin',
      '--symlink',
      'dash',
      '/usr/bin/sh',
      '--bind',
      fixture,
      fixture,
      '--chdir',
      home,
      '--bind',
      join(fixture, 'linger'),
      '/var/lib/systemd/linger',
      '--ro-bind',
      passwd,
      '/etc/passwd',
      '--ro-bind',
      group,
      '/etc/group',
      '--ro-bind',
      hosts,
      '/etc/hosts',
      '--ro-bind',
      '/usr/bin/git',
      '/fixture-git/git',
      ...programs.flatMap((name) => [
        '--ro-bind',
        realpathSync(`/usr/bin/${name}`),
        `/usr/bin/${name}`,
      ]),
      ...Object.entries(vars).flatMap(([key, value]) => ['--setenv', key, value]),
      '--',
      '/bin/sh',
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  );
  const ended = once(child, 'close');
  let error = '';
  child.stderr.setEncoding('utf8').on('data', (data) => {
    error += data;
  });
  child.stdin.on('error', () => {});
  let sequence = 0;
  const stopped = () => child.exitCode !== null || child.signalCode !== null;

  function start(script) {
    const prefix = join(fixture, `${run}-${++sequence}`);
    const log = `${prefix}.out`;
    const status = `${prefix}.status`;
    assert.equal(child.exitCode, null, error);
    child.stdin.write(`(set -eu
root=${shellWord(fixture)}
real_home=${shellWord(hostHome)}
for item in "$HOME" "$TMPDIR" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME" "$XDG_RUNTIME_DIR"; do
  canonical=$(realpath -m "$item")
  case "$canonical" in "$real_home"|"$real_home"/*) exit 125;; esac
  case "$canonical" in "$root"/*) ;; *) exit 125;; esac
done
test ! -S /run/user/${process.getuid()}/bus
test ! -x /usr/bin/node
${script}
) > ${shellWord(log)} 2>&1
printf '%s\\n' "$?" > ${shellWord(status)}
`);
    const output = () => (existsSync(log) ? readFileSync(log, 'utf8') : '');
    const completed = () => existsSync(status) && readFileSync(status, 'utf8').trim();
    return {
      output,
      wait: async () => {
        assert(await pollUntil(() => completed() || stopped(), 65_000), 'Lite command timed out');
        assert(completed(), `The isolated shell exited before the command finished. ${error}`);
        return { code: Number(completed()), output: output() };
      },
    };
  }

  return {
    home,
    temp,
    start,
    stop: async () => {
      child.stdin.end();
      if (!(await pollUntil(stopped, 5_000))) child.kill('SIGTERM');
      await ended;
    },
  };
}
