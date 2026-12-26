import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  copyFileSync,
  createReadStream,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { c2Auth } from '../../c2-auth.mjs';
import { C2 } from '../../c2-peer.mjs';
import {
  finishScenario,
  launchApp,
  logicalLines,
  phase,
  pollUntil,
  profileDir,
  REPO,
  showRightView,
} from '../../harness.mjs';
import { SERVER_PROTOCOL_GENERATION, teardownNames } from '../../harness-server-teardown.mjs';
import { isolatedHome } from '../../helpers/conduit-mcp-helpers.mjs';
import { showMachines } from '../../helpers/dashboard.mjs';
import { signInLaunch, startDesktopSignIn } from '../../helpers/desktop-enrollment.mjs';
import { liteSandbox, shellWord } from '../../helpers/lite-sandbox.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const built = process.env.CONDUIT_E2E_LITE_RELEASES;
if (process.platform !== 'linux' || process.arch !== 'x64' || !built) {
  console.log(
    'SKIP — run test/e2e/build-lite-fixture.mjs and set CONDUIT_E2E_LITE_RELEASES on Linux x64',
  );
  await finishScenario(0);
}
const manifest = (dir) =>
  JSON.parse(readFileSync(join(dir, 'conduit-lite-linux-x64.json'), 'utf8'));
const original = manifest(join(built, 'original'));
const update = manifest(join(built, 'update'));
const versions = JSON.parse(readFileSync(join(built, 'build.json'), 'utf8'));
assert.equal(original.version, versions.original);
assert.equal(update.version, versions.update);
const originalFile = original.files['linux-x64'];
const updateFile = update.files['linux-x64'];
const evidence = { versions };
const artifacts = process.env.E2E_ARTIFACT_DIR;
const root = mkdtempSync(join(tmpdir(), 'cg2-'));
const cloudRoot = profileDir('headless-lite-cloud');
const installerDir = join(cloudRoot, 'installer');
mkdirSync(installerDir);
for (const name of ['install.sh', 'install.ps1'])
  writeFileSync(join(installerDir, name), readFileSync(join(REPO, 'tools', 'installer', name)));
writeFileSync(
  join(installerDir, 'conduit-lite.json'),
  JSON.stringify({
    version: original.version,
    files: {
      'linux-x64': originalFile,
      ...Object.fromEntries(
        ['darwin-arm64', 'win32-x64'].map((platform) => [
          platform,
          {
            name: `conduit-lite-${original.version}-${platform}.tar.gz`,
            sha256: '0'.repeat(64),
          },
        ]),
      ),
    },
  }),
);
writeFileSync(join(root, 'update.sh'), readFileSync(join(installerDir, 'install.sh')));
writeFileSync(join(root, 'lite-offer.json'), JSON.stringify(update));
const archives = new Map([
  [`/${originalFile.name}`, join(built, 'original', originalFile.name)],
  [`/${updateFile.name}`, join(built, 'update', updateFile.name)],
]);
const corrupt = new Set(archives.keys());
const requests = new Map();
const downloads = createServer((req, res) => {
  const archive = archives.get(req.url);
  if (!archive) {
    res.writeHead(404).end();
    return;
  }
  requests.set(req.url, (requests.get(req.url) ?? 0) + 1);
  if (corrupt.has(req.url)) {
    res.end('incomplete fixture download');
    return;
  }
  createReadStream(archive)
    .on('error', () => res.destroy())
    .pipe(res);
});
const launcher = '"$HOME/.local/bin/conduit"';
const install = 'curl -fsSL "$CONDUIT_TEST_CLOUD/install" | /bin/sh';
const withoutHostTools = 'if command -v node || command -v git; then exit 125; fi';
const connected = (text) => text.match(/Connected to [^\s]+ as ([0-9a-f-]{36})\./i)?.[1];
const unit = join(root, 'config', 'systemd', 'user', 'conduit-lite.service');
// With a package under test, the other machine of the network is that package's Desktop.
const packagedDesktop = Boolean(process.env.CONDUIT_E2E_PACKAGED_APP);
let cloud;
let sandbox;
let desktop;
let code = 0;

async function mustRun(script) {
  const result = await sandbox.start(script).wait();
  assert.equal(
    result.code,
    0,
    result.output.replace(/\/join\/[^\s]+|confirm code [^\s]+/g, '[fixture enrollment]'),
  );
  return result.output;
}

async function readDirectory(page) {
  return page.evaluate(async () => {
    const result = await fetch('/v2/directory').then((response) => response.json());
    return result.ok ? result.value : null;
  });
}

/** Signs a Desktop of its own into the browser's account and returns its machine's name. */
async function addDesktop(page) {
  phase('add the packaged Desktop to the same account');
  const userData = profileDir('headless-lite-desktop');
  const browser = signInLaunch(userData);
  desktop = await launchApp({
    userDataDir: userData,
    openFolder: false,
    extraArgs: browser.extraArgs,
    env: {
      ...isolatedHome(userData).env,
      ...browser.env,
      CONDUIT_E2E: '1',
      CONDUIT_CLOUD_ORIGIN: cloud.origin,
    },
  });
  const signIn = await startDesktopSignIn(desktop, cloud.origin, browser);
  await page.goto(`${cloud.origin}/desktop/${signIn.id}`);
  await page.getByRole('button', { name: 'Continue as Owner', exact: true }).click();
  const code = await page.locator('output[aria-label="Code"]').textContent();
  await signIn.codeBox.click();
  await desktop.page.keyboard.insertText(code);
  await desktop.page.getByRole('button', { name: 'Use this code', exact: true }).click();
  assert(
    await pollUntil(async () => (await signIn.status()).value.state === 'signed-in', 25_000),
    'The packaged Desktop did not complete sign-in',
  );
  await page.goto(cloud.origin);
  const card = (await showMachines(page)).content.locator('.machine-row');
  await card.waitFor();
  evidence.packagedDesktopMachine = await card.getAttribute('data-name');
  return evidence.packagedDesktopMachine;
}

async function runHeadless({ page, login, newTab }, assetOrigin) {
  await login();
  const desktopName = packagedDesktop ? await addDesktop(page) : undefined;
  const { content } = await showMachines(page);
  assert.equal(await content.locator('.machine-row').count(), desktopName ? 1 : 0);
  /** The Lite machine's row, beside the Desktop's when there is one. */
  const liteRow = content.locator(
    desktopName ? `.machine-row:not([data-name=${JSON.stringify(desktopName)}])` : '.machine-row',
  );
  sandbox = liteSandbox(root, cloud.origin, assetOrigin, 'install');

  phase('reject an incorrect Lite archive in a home without Node or Git');
  const negative = await sandbox.start(`${withoutHostTools}; ${install}`).wait();
  assert.equal(negative.code, 1, negative.output);
  assert.match(negative.output, /SHA-256 mismatch/);
  assert(!readInstalled());
  evidence.rejectedWrongArchive = true;
  corrupt.delete(`/${originalFile.name}`);

  phase('run the served install command and approve the printed link at phone width');
  const installation = sandbox.start(`${withoutHostTools}; ${install}`);
  const awaiting = await pollUntil(
    () => installation.output().match(/Open (https?:\/\/\S+) and confirm code (\S+)\./),
    50_000,
  );
  assert(awaiting, 'The Lite installer did not print its device-code approval instructions');
  const [line, link, deviceCode] = awaiting;
  assert.equal(new URL(link).origin, cloud.origin);
  const phone = await newTab();
  let confirmation;
  let approvedAt;
  try {
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.goto(link);
    const connect = phone.getByRole('button', { name: 'Connect', exact: true });
    await connect.waitFor();
    assert.equal(await phone.evaluate(() => innerWidth), 390);
    await phone.getByText(deviceCode, { exact: true }).waitFor();
    const bounds = await connect.boundingBox();
    assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
    if (artifacts) confirmation = await phone.screenshot();
    approvedAt = performance.now();
    await connect.click();
    await phone.getByRole('heading', { name: /connected/i }).waitFor();
  } finally {
    await phone.close();
  }
  const installed = await installation.wait();
  assert.equal(installed.code, 0);
  const machine = connected(installed.output);
  assert(machine, 'The installer did not confirm enrollment in the terminal');
  const card = liteRow;
  await card.waitFor({ state: 'visible' });
  evidence.dashboardVisibleAfterApprovalMs = Math.round(performance.now() - approvedAt);
  const name = await card.getAttribute('data-name');
  assert((await readDirectory(page)).machines.some(({ id }) => id === machine));
  assert.match(installed.output, /To start before sign-in, run loginctl enable-linger 'cg2'/);
  const unitText = readFileSync(unit, 'utf8');
  assert.match(unitText, /ExecStart=:\/bin\/sh .*conduit" status/);
  assert.match(unitText, /WantedBy=default\.target/);
  evidence.noNodeOrGitInstall = true;
  evidence.phoneWidth = 390;
  evidence.dashboardMachine = name;
  evidence.lingerOffPrompt = true;
  evidence.unit = unitText;
  evidence.installTranscript = [
    `curl -fsSL ${cloud.origin}/install | sh`,
    line
      .replace(link, `${cloud.origin}/join/[fixture]`)
      .replaceAll(deviceCode, '[consumed test code]'),
    `Connected to ${cloud.origin} as ${machine}.`,
  ];
  if (artifacts) {
    mkdirSync(artifacts, { recursive: true });
    writeFileSync(
      join(artifacts, 'headless-lite-install.txt'),
      `${evidence.installTranscript.join('\n')}\n`,
    );
    writeFileSync(join(artifacts, 'headless-lite-phone-connect.png'), confirmation);
  }

  const oldGit = join(root, 'old-git');
  mkdirSync(oldGit);
  writeFileSync(
    join(oldGit, 'git'),
    `#!/bin/sh
if [ "$1" = --version ]; then echo 'git version 2.24.0'; exit 0; fi
for arg do
  case "$arg" in --pathspec-from-file=*) echo "error: unknown option 'pathspec-from-file'" >&2; exit 129;; esac
done
exec /fixture-git/git "$@"
`,
    { mode: 0o700 },
  );
  const withOldGit = `export PATH=${shellWord(oldGit)}:"$PATH"`;
  phase('start a new PID namespace with the same Lite profile and Git 2.24 compatibility fixture');
  await sandbox.stop();
  sandbox = liteSandbox(root, cloud.origin, assetOrigin, 'restart');
  const afterStop = await mustRun(`ps -eo comm | grep -E '^(node|conduit-hc)$' || :`);
  assert.equal(afterStop.trim(), '');
  const restartAt = performance.now();
  const status = await mustRun(`${withOldGit}
git --version
${launcher} status`);
  assert.match(status, /git version 2\.24\.0/);
  evidence.firstStatusAfterRestart = status.replace(/^git version [^\n]+\n/m, '').trim();
  evidence.firstStatusAfterRestartMs = Math.round(performance.now() - restartAt);
  let restored = connected(status);
  if (!restored)
    restored = await pollUntil(async () => connected(await mustRun(`${launcher} status`)), 15_000);
  assert.equal(
    restored,
    machine,
    `Lite did not restore its saved identity after restart. ${status}`,
  );
  assert(
    await pollUntil(async () => {
      const matches = (await readDirectory(page))?.machines.filter(({ id }) => id === machine);
      return matches?.length === 1 && matches[0].online;
    }, 20_000),
    'The original Lite machine did not return online in Machines after restart',
  );
  evidence.restartReusedMachine = true;
  evidence.restartVisibleMs = Math.round(performance.now() - restartAt);
  evidence.olderGitOutput = status.split('\n').find((entry) => entry.startsWith('git version '));

  await mustRun(`for command in /proc/[0-9]*/cmdline; do
  if grep -zq '/server/main[.]js$' "$command" 2>/dev/null; then
    environ=$(dirname "$command")/environ
    grep -zFxq CONDUIT_E2E=1 "$environ"
    grep -zFxq "CONDUIT_E2E_LITE_MANIFEST=$CONDUIT_E2E_LITE_MANIFEST" "$environ"
    exit 0
  fi
done
echo 'The restarted Lite server did not inherit the test manifest' >&2
exit 1`);
  const profile = join(root, 'config', 'conduit');
  const { serverEndpoint } = teardownNames(profile, process.platform, sandbox.temp);
  const peer = await C2.open(serverEndpoint);
  try {
    await peer.call('hello', {
      appVersion: original.version,
      generation: SERVER_PROTOCOL_GENERATION,
      auth: c2Auth(profile),
    });
    const settings = await peer.call('machine.settings', {});
    assert(settings.ok, 'The restarted Lite Engine did not answer local Machine settings');
    evidence.localMachineSettings = settings.value;
    assert.equal(settings.value.update?.version, update.version);
  } finally {
    peer.socket.destroy();
  }
  // Remove this reload when T1.7 refreshes Machine settings after an Engine restart.
  await page.reload();
  await showMachines(page);

  const installedVersion = () =>
    JSON.parse(readFileSync(join(root, 'config/conduit/profile-version'), 'utf8')).version;
  const updatePath = `/${updateFile.name}`;
  const updateButton = page.getByRole('menuitem', { name: 'Update', exact: true });
  const openRowMenu = async () => {
    await card.hover();
    await card.getByRole('button', { name: `More for ${name}`, exact: true }).click();
  };
  const updateFailure = card.getByRole('img', {
    name: `${update.version} didn’t install`,
    exact: true,
  });
  phase('show the failed update on the real Machines row after its checksum check');
  await openRowMenu();
  await updateButton.click();
  await updateFailure.waitFor();
  await openRowMenu();
  await updateButton.waitFor();
  await page.keyboard.press('Escape');
  assert.equal(requests.get(updatePath), 1);
  assert.equal(installedVersion(), original.version);
  evidence.failedUpdate = await updateFailure.getAttribute('aria-label');
  if (artifacts)
    await page.screenshot({ path: join(artifacts, 'headless-lite-update-failed.png') });

  phase('retry the update from the same Machines row and verify the installed release');
  corrupt.delete(updatePath);
  await openRowMenu();
  await updateButton.click();
  assert(
    await pollUntil(
      async () =>
        (await readDirectory(page))?.machines.some(
          ({ id, version, online }) => id === machine && version === update.version && online,
        ),
      35_000,
    ),
    'The original Lite machine did not report the new release after retry',
  );
  await card.waitFor();
  await updateFailure.waitFor({ state: 'hidden' });
  await openRowMenu();
  await page.getByRole('menuitem', { name: 'Remove', exact: true }).waitFor();
  assert.equal(await updateButton.count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(requests.get(updatePath), 2);
  assert.equal(installedVersion(), update.version);
  evidence.updateReusedMachine = true;
  if (artifacts)
    await page.screenshot({ path: join(artifacts, 'headless-lite-update-retried.png') });

  phase('verify the installer service prompt with a disposable lingering marker');
  writeFileSync(join(root, 'linger', 'cg2'), '');
  const updated = await mustRun(`${withOldGit}
/bin/sh ${shellWord(join(root, 'update.sh'))} ${shellWord(update.version)} ${shellWord(updateFile.sha256)} "$CONDUIT_TEST_CLOUD"`);
  assert(!updated.includes('loginctl enable-linger'));
  assert.equal(connected(updated), machine);
  evidence.lingerOnPromptAbsent = true;
  evidence.olderGitOutput = updated.split('\n').find((entry) => entry.startsWith('git version '));

  phase('start a system shell on the Engine from the browser');
  const work = join(sandbox.home, 'project');
  mkdirSync(work);
  writeFileSync(join(work, 'enrollment.txt'), 'original');
  await mustRun(`cd "$HOME/project"
/fixture-git/git init -q
/fixture-git/git add enrollment.txt
/fixture-git/git -c user.name=Fixture -c user.email=fixture@example.test -c commit.gpgsign=false commit -qm 'Original'`);
  await card.locator('.machine-row__title').click();
  await page.getByRole('button', { name: 'New agent', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New agent', exact: true });
  await dialog.getByRole('button', { name: 'Agent', exact: true }).click();
  await page.getByRole('menuitem', { name: 'sh', exact: true }).click();
  await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
  const folders = page.getByRole('dialog', { name: 'Choose a folder' });
  await folders.getByRole('option', { name: /^project\b/ }).dblclick();
  assert(
    await pollUntil(
      async () => (await folders.locator('.fb__chosen').getAttribute('title')) === work,
      10_000,
    ),
    'The remote folder picker did not choose the test repository',
  );
  await folders.getByRole('button', { name: 'Choose', exact: true }).click();
  await dialog.getByRole('button', { name: 'Start', exact: true }).click();
  const terminal = page.locator('.termpane:visible .xterm');
  await terminal.click();
  await page.keyboard.insertText('printf revised > enrollment.txt');
  await page.keyboard.press('Enter');
  const proof = join(work, 'enrollment.txt');
  assert(
    await pollUntil(() => readText(proof) === 'revised', 15_000),
    'The browser command did not reach the Lite shell',
  );
  evidence.browserShellRan = true;
  phase('stage the browser edit through the remote index path with the Git compatibility fixture');
  await showRightView(page, 'changes');
  const changes = page.locator('#right-pane[data-right-view="changes"]');
  await changes.getByText('enrollment.txt', { exact: true }).waitFor();
  await changes.getByRole('button', { name: /^Review changes\b/ }).click();
  await page.getByRole('button', { name: 'Stage all', exact: true }).click();
  assert(
    await pollUntil(
      async () =>
        (await mustRun('cd "$HOME/project"\n/fixture-git/git show :enrollment.txt')) === 'revised',
      10_000,
    ),
    'The Browser did not stage the revised bytes in the Lite repository',
  );
  evidence.browserStageAllOnOlderGit = true;
  await page.locator('button.tab[data-tabid="__terminal__"]').click();
  await terminal.click();
  await page.keyboard.insertText('exit');
  await page.keyboard.press('Enter');
  assert(
    await pollUntil(
      async () =>
        (await readDirectory(page))?.sessions.every(
          (session) => session.machine !== machine || session.state === 'ended',
        ),
      20_000,
    ),
    'The shell did not exit before uninstall',
  );
  await installAndRunCodex({ page, card, machine, work });

  phase('uninstall Lite from the sandbox and verify sign-out and retained data');
  const removed = await mustRun(`${launcher} uninstall`);
  assert.match(removed, /Removed Conduit Lite\. Your data remains/);
  assert(!readInstalled());
  assert.equal(readText(unit), null);
  assert(readText(join(root, 'config/conduit/profile-version')));
  assert(
    await pollUntil(
      async () => (await readDirectory(page))?.machines.every(({ id }) => id !== machine),
      20_000,
    ),
  );
  evidence.uninstalledKeepingData = true;
}

/**
 * Codex itself needs npm, the internet and a person's account. These two stand in for npm and the
 * program it would fetch; the buttons, the typed commands and the states they lead to are real.
 */
function standInCodex() {
  copyFileSync(
    join(import.meta.dirname, '../../fixtures/fake-codex-app-server.cjs'),
    join(sandbox.home, 'codex-app-server.cjs'),
  );
  writeFileSync(
    join(sandbox.home, 'codex-stand-in'),
    `#!/bin/sh
# Conduit's own Node runs what starts this.
[ "$1" = app-server ] && exec "/proc/$PPID/exe" "$HOME/codex-app-server.cjs" "$@"
case "$1 $2" in
  "--version ") echo 'codex-cli 0.99.0' ;;
  "login status") if [ -f "$HOME/.codex-signed-in" ]; then echo 'Logged in using ChatGPT'; else echo 'Not logged in'; fi ;;
  "login --device-auth") : > "$HOME/.codex-signed-in"; echo 'Successfully logged in' ;;
  *) echo CODEX-READY; while read -r line; do printf 'CODEX-HEARD %s\\n' "$line"; done ;;
esac
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(sandbox.home, '.local/bin/npm'),
    `#!/bin/sh
if [ "$*" != "install -g --prefix $HOME/.local @openai/codex" ]; then echo "unexpected npm $*" >&2; exit 1; fi
cp "$HOME/codex-stand-in" "$HOME/.local/bin/codex"
`,
    { mode: 0o755 },
  );
}

async function terminalShows(page, text) {
  const host = page.locator('.termhost[data-sessionid]:visible');
  await host.waitFor();
  const id = await host.getAttribute('data-sessionid');
  assert(
    await pollUntil(
      async () => (await logicalLines(page, id))?.some((line) => line.includes(text)),
      20_000,
    ),
    `The terminal never showed ${text}`,
  );
}

async function submit(page, text) {
  await page.locator('.termpane:visible .xterm').click();
  if (text) await page.keyboard.insertText(text);
  await page.keyboard.press('Enter');
}

async function installAndRunCodex({ page, card, machine, work }) {
  standInCodex();
  const openMachine = async () => {
    await showMachines(page);
    await card.locator('.machine-row__title').click();
  };
  const program = page.locator('.machine__program').filter({ hasText: 'Codex' });

  phase('install and sign in to Codex from the machine page');
  // The shell ended with its review tab open, so the Editor asks what to do with the two.
  const ended = page.getByRole('alertdialog', { name: 'Terminal exited' });
  await ended.getByRole('button', { name: 'Close session', exact: true }).click();
  await openMachine();
  await program.getByRole('button', { name: 'Install', exact: true }).waitFor();
  evidence.agentCliRows = await page.locator('.machine__program').allInnerTexts();
  await program.getByRole('button', { name: 'Install', exact: true }).click();
  await terminalShows(page, 'npm install -g');
  await submit(page);
  await submit(page, 'exit');
  await openMachine();
  const signIn = program.getByRole('button', { name: 'Sign in', exact: true });
  await signIn.waitFor({ timeout: 90_000 });
  await signIn.click();
  await terminalShows(page, 'codex login --device-auth');
  await submit(page);
  await submit(page, 'exit');
  await openMachine();
  // The engine asks a signed-out program again only after a minute.
  await signIn.waitFor({ state: 'hidden', timeout: 120_000 });
  await program.getByText('0.99.0', { exact: true }).waitFor();

  phase('start a Codex agent there from the browser and type to it');
  await page.getByRole('button', { name: 'New agent', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New agent', exact: true });
  await dialog.getByRole('button', { name: 'Agent', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Codex\b/ }).click();
  await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
  const folders = page.getByRole('dialog', { name: 'Choose a folder' });
  // It opens in the folder the last agent on this machine used.
  assert(
    await pollUntil(
      async () => (await folders.locator('.fb__chosen').getAttribute('title')) === work,
      10_000,
    ),
  );
  await folders.getByRole('button', { name: 'Choose', exact: true }).click();
  await dialog.getByRole('button', { name: 'Start', exact: true }).click();
  await terminalShows(page, 'CODEX-READY');
  await submit(page, 'hello-from-the-browser');
  await terminalShows(page, 'CODEX-HEARD hello-from-the-browser');
  assert(
    await pollUntil(
      async () =>
        (await readDirectory(page))?.sessions.some(
          (session) => session.machine === machine && session.state !== 'ended',
        ),
      20_000,
    ),
    'The directory does not list the running Codex agent',
  );
  evidence.codexInstalledSignedInAndStarted = true;
  await page.keyboard.press('Control+d');
  assert(
    await pollUntil(
      async () =>
        (await readDirectory(page))?.sessions.every(
          (session) => session.machine !== machine || session.state === 'ended',
        ),
      20_000,
    ),
    'The Codex agent and its setup terminals did not end',
  );

  phase('an agent that exits at once can still be read, and says it ended');
  await openMachine();
  await page.getByRole('button', { name: 'New agent', exact: true }).click();
  await dialog.getByRole('button', { name: 'Agent', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Custom command…', exact: true }).click();
  await dialog
    .getByRole('textbox', { name: 'Command', exact: true })
    .fill('sh -c "echo AGENT-SAYS-GOODBYE"');
  await dialog.getByRole('textbox', { name: 'Label', exact: true }).fill('Goodbye');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await dialog
    .getByRole('button', { name: 'Agent', exact: true })
    .filter({ hasText: 'Goodbye' })
    .waitFor();
  await dialog.getByRole('button', { name: 'Start', exact: true }).click();
  const readEnded = async () => {
    await visibleBox(page, page.getByText('This session ended', { exact: true }), 'Ended state');
    await page.getByRole('button', { name: 'Start again', exact: true }).waitFor();
    await terminalShows(page, 'AGENT-SAYS-GOODBYE');
  };
  await readEnded();
  // Drawn anew from what the machine kept.
  await page.reload();
  // A browser picks no other machine's agent by itself.
  await page.locator('[aria-label^="project, Stopped"]').first().click();
  await readEnded();
}

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
const readInstalled = () => readText(join(root, 'home/.local/bin/conduit'));

try {
  downloads.listen(0, '127.0.0.1');
  await once(downloads, 'listening');
  cloud = await webCloud(cloudRoot, { installerDir });
  const assetOrigin = `http://127.0.0.1:${downloads.address().port}`;
  await webAccount('headless-lite-owner', (browser) => runHeadless(browser, assetOrigin), cloud);
} catch (error) {
  console.error(error);
  code = 1;
} finally {
  try {
    await desktop?.cleanup();
    await sandbox?.stop();
    await cloud?.close();
  } finally {
    downloads.close();
    if (artifacts) {
      mkdirSync(artifacts, { recursive: true });
      writeFileSync(
        join(artifacts, 'headless-lite-acceptance.json'),
        JSON.stringify(evidence, null, 2),
      );
    }
    rmSync(root, { recursive: true, force: true });
  }
}
await finishScenario(code);
