// The plan's last proof (2026-12-22-one-network, "Once at the end" 2): both Network core scenarios
// on the packaged Desktop and the Lite installer, with two engines and a local Cloud. Linux x64.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (process.platform !== 'linux' || process.arch !== 'x64') {
  console.error('This proof runs on Linux x64. The Windows and macOS packages are proven there.');
  process.exit(1);
}
const repo = resolve(import.meta.dirname, '../..');
const out = join(repo, 'out', 'package-proof');
const lite = join(out, 'lite');
const vendor = join(repo, 'apps/desktop/packaging/vendor');
const app = join(repo, 'dist', 'linux-unpacked');
const run = (command, args, env = {}) =>
  execFileSync(command, args, { cwd: repo, stdio: 'inherit', env: { ...process.env, ...env } });

/** The working tree as a git tree, so the Lite archive is built from what the Desktop is built from. */
function workingTree() {
  const dir = mkdtempSync(join(tmpdir(), 'cpp-index-'));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  try {
    git('read-tree', 'HEAD');
    git('add', '--all');
    return git('write-tree');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --reuse keeps the builds of the last run, for work on the scenarios themselves.
if (!process.argv.includes('--reuse')) {
  run('npm', ['run', 'build']);
  run(process.execPath, [
    'apps/desktop/packaging/fetch-runtime.mjs',
    '--platform',
    'linux',
    '--arch',
    'x64',
  ]);
  rmSync(app, { recursive: true, force: true });
  run('npx', ['electron-builder', '--linux', '--x64', '--dir', '--publish', 'never']);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  run(process.execPath, ['test/e2e/build-lite-fixture.mjs', lite, vendor, workingTree()]);
}

// The packaged Desktop keeps its device key in the session's keyring. It gets a D-Bus session and a
// keyring of its own, so nothing reaches the ones of whoever runs this.
const inPrivateSession = `
  gnome-keyring-daemon --foreground --unlock --components=secrets <<<proof >/dev/null &
  keyring=$!
  trap 'kill $keyring' EXIT
  env HOME="$REAL_HOME" XDG_RUNTIME_DIR="$REAL_RUNTIME" XDG_DATA_HOME= "$@"
`;
const named = process.argv.slice(2).filter((arg) => arg !== '--reuse');
for (const scenario of named.length
  ? named
  : ['desktop-enrollment-first-run', 'headless-lite-enrollment']) {
  const session = mkdtempSync(join(tmpdir(), 'cpp-'));
  mkdirSync(join(session, 'run'), { mode: 0o700 });
  // A bus with no service files, so no portal or desktop service is started on it.
  const busConfig = join(session, 'bus.conf');
  writeFileSync(
    busConfig,
    `<busconfig><type>session</type><listen>unix:dir=${session}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>`,
  );
  try {
    run(
      'dbus-run-session',
      [
        `--config-file=${busConfig}`,
        '--',
        'bash',
        '-c',
        inPrivateSession,
        'session',
        process.execPath,
        'test/e2e/run-smoke.mjs',
        scenario,
      ],
      {
        REAL_HOME: process.env.HOME,
        REAL_RUNTIME: process.env.XDG_RUNTIME_DIR ?? '',
        HOME: session,
        XDG_DATA_HOME: join(session, 'data'),
        XDG_RUNTIME_DIR: join(session, 'run'),
        CONDUIT_E2E_PACKAGED_APP: app,
        CONDUIT_E2E_LITE_RELEASES: lite,
        E2E_ARTIFACT_DIR: join(out, 'evidence', scenario),
      },
    );
  } finally {
    rmSync(session, { recursive: true, force: true });
  }
}
