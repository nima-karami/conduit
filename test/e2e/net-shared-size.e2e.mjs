import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assert,
  finishScenario,
  launchApp,
  logicalLines,
  phase,
  pollUntil,
  REPO,
  runCommand,
} from './harness.mjs';
import { addSshMachine } from './net-app-helpers.mjs';
import { startServer } from './net-helpers.mjs';

const WAIT = 15_000;
const SSH_ENV = {
  CONDUIT_E2E: '1',
  CONDUIT_SSH_PATH: process.execPath,
  CONDUIT_E2E_SSH_ARGS_PREFIX: JSON.stringify([join(REPO, 'test/e2e/fixtures/fake-ssh.cjs')]),
};

const PROGRAM = String.raw`
process.stdin.setRawMode(true);
let previous;
function measure() {
  process.stdout._refreshSize();
  const size = process.stdout.getWindowSize().join('x');
  if (size === previous) return;
  previous = size;
  process.stdout.write('GRID ' + size + '\r\n');
}
setInterval(measure, 40);
measure();
process.stdin.on('data', (bytes) => {
  const key = bytes.toString();
  if (key === 'm') process.stdout.write('\x1b[?1000h\x1b[?1006h');
  else if (key === 'h') {
    for (let index = 0; index < 20; index++) process.stdout.write('HISTORY ' + index + '\r\n');
  } else if (!key.startsWith('\x1b')) process.stdout.write('INPUT ' + key + '\r\n');
});
`;

export async function sizeWindow(app, width, height) {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height);
    },
    { width, height },
  );
}

function setProfileTheme(profile, theme) {
  if (!theme) return;
  const file = join(profile, 'settings.json');
  const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { version: 1 };
  writeFileSync(file, JSON.stringify({ ...config, settings: { ...config.settings, theme } }));
}

export function terminalGrid(page, key) {
  return page.evaluate((id) => {
    const term = window.__terms?.[id];
    return term ? `${term.cols}x${term.rows}` : null;
  }, key);
}

export async function launchSharedSize({
  theme,
  localSize = [1320, 780],
  remoteSize = [940, 620],
} = {}) {
  let host;
  let controller;
  let local;
  let remote;
  const cleanup = async () => {
    try {
      await remote?.cleanup();
      await local?.cleanup();
    } finally {
      await Promise.all([controller?.stop(), host?.stop()]);
    }
  };
  try {
    host = await startServer('size-host', { electronProfile: true, serverEnv: SSH_ENV });
    controller = await startServer('size-controller', {
      electronProfile: true,
      serverEnv: SSH_ENV,
    });
    await host.c2.call('serverSettings.patch', { patch: { networkSelfName: 'Studio' } });
    await controller.c2.call('serverSettings.patch', { patch: { networkSelfName: 'Laptop' } });
    setProfileTheme(host.userData, theme);
    setProfileTheme(controller.userData, theme);
    local = await launchApp({ userDataDir: host.userData, openFolder: false, env: SSH_ENV });
    remote = await launchApp({ userDataDir: controller.userData, openFolder: false, env: SSH_ENV });
    await sizeWindow(local.app, ...localSize);
    await sizeWindow(remote.app, ...remoteSize);
    await Promise.all(
      [local.page, remote.page].map((page) =>
        page.evaluate(() => {
          window.__terms = {};
        }),
      ),
    );

    const { sessionId } = await host.c2.call('sessions.create', {
      agentId: 'conduit:command',
      home: host.work,
      command: { command: process.execPath, args: ['-e', PROGRAM] },
      brief: { kind: 'none' },
      placement: { focus: true },
    });
    const localPane = local.page.locator(`[data-sessionid="${sessionId}"] .termpane-wrap`);
    await localPane.locator('.xterm').waitFor({ timeout: WAIT });
    assert(
      await pollUntil(
        async () =>
          (await logicalLines(local.page, sessionId))?.some((line) => line.includes('GRID ')),
        WAIT,
        40,
      ),
      'the local console never printed its dimensions',
    );

    const { bId, bName } = await addSshMachine(controller.c2, host, WAIT);
    await remote.page
      .getByRole('treeitem', { name: `${bName}, connected`, exact: true })
      .click({ timeout: WAIT });
    const machine = remote.page.locator('.link-page');
    await machine
      .getByRole('heading', { name: 'Sessions', exact: true })
      .locator('..')
      .getByRole('button', { name: 'Open', exact: true })
      .click({ timeout: WAIT });
    const remotePane = remote.page.locator('.remote-pane');
    await remotePane.locator('.xterm').waitFor({ timeout: WAIT });
    const remoteKey = `remote:${bId}:${sessionId}`;
    await remotePane
      .getByRole('button', { name: 'Use this size', exact: true })
      .waitFor({ timeout: WAIT });
    return {
      local,
      remote,
      host,
      controller,
      localPane,
      remotePane,
      sessionId,
      remoteKey,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

const lastProgramGrid = async (page, key) =>
  (await logicalLines(page, key))
    ?.flatMap((line) => [...line.matchAll(/GRID (\d+x\d+)/g)].map((m) => m[1]))
    .at(-1);

async function run() {
  const h = await launchSharedSize({ remoteSize: [900, 525] });
  const { local, remote, localPane, remotePane, sessionId, remoteKey, controller } = h;
  const sizeOfLocal = () => terminalGrid(local.page, sessionId);
  const sizeOfRemote = () => terminalGrid(remote.page, remoteKey);
  const gridsAgree = (size) =>
    pollUntil(
      async () => (await sizeOfLocal()) === size && (await sizeOfRemote()) === size,
      500,
      15,
    );
  const visibleLines = async (page, key) =>
    (await logicalLines(page, key))?.filter((line) => /^(GRID|INPUT|HISTORY) /.test(line));
  const mirrors = async (pane) => pane.getByRole('button', { name: 'Use this size' }).isVisible();
  const focusAt = async (pane) => {
    const box = await pane.locator('.xterm-screen').boundingBox();
    assert(box, 'the terminal grid has no bounds');
    const view = await pane.boundingBox();
    assert(view, 'the pane has no bounds');
    await pane.page().mouse.click(Math.max(box.x, view.x) + 10, Math.max(box.y, view.y + 34) + 10);
  };
  const clickClaim = async (pane) => {
    const button = pane.getByRole('button', { name: 'Use this size', exact: true });
    const [buttonBox, paneBox, gridBox] = await Promise.all([
      button.boundingBox(),
      pane.boundingBox(),
      pane.locator('.xterm-screen').boundingBox(),
    ]);
    assert(
      buttonBox &&
        paneBox &&
        gridBox &&
        buttonBox.x >= paneBox.x &&
        buttonBox.x + buttonBox.width <= paneBox.x + paneBox.width &&
        buttonBox.y >= paneBox.y &&
        buttonBox.y + buttonBox.height <= gridBox.y,
      'the claim button sits inside the pane, above the first row',
    );
    await button.click();
    assert(
      await pane.locator('textarea').evaluate((node) => node === document.activeElement),
      'click returns focus to xterm',
    );
  };
  try {
    const initial = await sizeOfLocal();
    assert(initial && (await gridsAgree(initial)), 'both panes show the initial grid');

    phase('only typing takes the grid');
    await focusAt(remotePane);
    await remote.page.keyboard.press('a');
    assert(
      await pollUntil(
        async () => {
          const size = await sizeOfRemote();
          return size && size !== initial && size === (await sizeOfLocal());
        },
        500,
        15,
      ),
      'the remote claim reached both xterms',
    );
    const small = await sizeOfRemote();
    assert(
      await pollUntil(
        async () => (await lastProgramGrid(local.page, sessionId)) === small,
        WAIT,
        30,
      ),
      'the program saw the remote grid',
    );
    await remote.page.keyboard.press('h');
    assert(
      await pollUntil(
        async () =>
          (await visibleLines(local.page, sessionId))?.includes('HISTORY 19') &&
          JSON.stringify(await visibleLines(local.page, sessionId)) ===
            JSON.stringify(await visibleLines(remote.page, remoteKey)),
        WAIT,
        30,
      ),
      'both xterms show the same logical lines',
    );

    await focusAt(localPane);
    await local.page.keyboard.press('b');
    assert(
      await pollUntil(
        async () => {
          const size = await sizeOfLocal();
          return size && size !== small && size === (await sizeOfRemote());
        },
        500,
        15,
      ),
      'the local claim reached both xterms',
    );
    assert(
      Number((await sizeOfLocal()).split('x')[1]) > Number(small.split('x')[1]),
      'the local claim grew rows',
    );
    for (const [page, key] of [
      [local.page, sessionId],
      [remote.page, remoteKey],
    ]) {
      const lines = await visibleLines(page, key);
      for (let index = 0; index < 20; index++)
        assert(lines?.includes(`HISTORY ${index}`), `history line ${index} survived rows-grow`);
    }

    phase('a mirror can resize, focus and report mouse input without changing the PTY');
    await local.page.keyboard.press('m');
    const before = await sizeOfLocal();
    assert(
      await pollUntil(
        async () => (await lastProgramGrid(local.page, sessionId)) === before,
        WAIT,
        30,
      ),
      'program reached the local grid',
    );
    await sizeWindow(remote.app, 760, 560);
    await focusAt(remotePane);
    await remote.page.mouse.wheel(0, 160);
    assert(await gridsAgree(before), 'mirror interactions preserved both grids');
    assert(
      (await lastProgramGrid(local.page, sessionId)) === before,
      'mirror interactions preserved the program grid',
    );

    phase('a wide grid scrolls by wheel and by keyboard');
    const scroller = remotePane.locator('.terminal-grid-scroll--wide');
    await scroller.waitFor({ timeout: WAIT });
    await scroller.hover();
    await remote.page.mouse.wheel(240, 0);
    assert(
      await pollUntil(() => scroller.evaluate((node) => node.scrollLeft > 0), WAIT, 30),
      'the wheel moved the grid',
    );
    await scroller.evaluate((node) => {
      node.scrollLeft = 0;
    });
    await scroller.focus();
    await remote.page.keyboard.press('ArrowRight');
    assert(
      await pollUntil(() => scroller.evaluate((node) => node.scrollLeft > 0), WAIT, 30),
      'the arrow key moved the grid',
    );

    phase('claim by click, keyboard and command palette');
    await sizeWindow(remote.app, 940, 620);
    await clickClaim(remotePane);
    assert(await pollUntil(() => mirrors(localPane), WAIT, 30), 'remote click claimed the grid');
    const keyboard = localPane.getByRole('button', { name: 'Use this size' });
    await keyboard.focus();
    await local.page.keyboard.press('Shift+Tab');
    await local.page.keyboard.press('Tab');
    assert(
      await keyboard.evaluate((node) => node === document.activeElement),
      'Tab reached the claim button',
    );
    await local.page.keyboard.press('Enter');
    assert(
      await localPane.locator('textarea').evaluate((node) => node === document.activeElement),
      'Enter returns focus to xterm',
    );
    assert(await pollUntil(() => mirrors(remotePane), WAIT, 30), 'local keyboard claimed the grid');
    await runCommand(remote.page, 'Use this size for the terminal');
    assert(await pollUntil(() => mirrors(localPane), WAIT, 30), 'palette claimed the grid');

    phase('restarting the mirror server leaves the session grid alone');
    await clickClaim(localPane);
    assert(await pollUntil(() => mirrors(remotePane), WAIT, 30), 'local pane owns the grid again');
    const finalSize = await sizeOfLocal();
    await controller.c2.call('server.restart', { reason: 'user' });
    assert(await pollUntil(() => controller.c2.closed, WAIT, 30), 'mirror server stopped');
    assert((await sizeOfLocal()) === finalSize, 'mirror server restart preserved grid');
    assert(
      await pollUntil(
        async () => (await lastProgramGrid(local.page, sessionId)) === finalSize,
        WAIT,
        30,
      ),
      'mirror restart preserved the program grid',
    );
  } finally {
    await h.cleanup();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await run();
    await finishScenario(0);
  } catch (error) {
    console.error(error);
    await finishScenario(1);
  }
}
