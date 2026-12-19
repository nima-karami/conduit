import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assert,
  closeApp,
  finishScenario,
  launchApp,
  logicalLines,
  ownHc,
  phase,
  pollUntil,
  REPO,
  runCommand,
  showRightView,
} from './harness.mjs';
import { addSshMachine, appServerClient } from './net-app-helpers.mjs';
import { readAudit, startServer } from './net-helpers.mjs';

const WAIT = 15_000;
const LOCAL_SIZE = [1580, 845];
const SSH_ENV = {
  CONDUIT_E2E: '1',
  CONDUIT_SSH_PATH: process.execPath,
  CONDUIT_E2E_SSH_ARGS_PREFIX: JSON.stringify([join(REPO, 'test/e2e/fixtures/fake-ssh.cjs')]),
};

const PROGRAM = String.raw`
const { writeFileSync } = require("node:fs");
process.stdin.setRawMode(true);
let previous;
function measure() {
  process.stdout._refreshSize();
  const size = process.stdout.getWindowSize().join('x');
  if (size === previous) return;
  if (!previous) process.stdout.write('\x1b[' + process.stdout.rows + ';1H');
  previous = size;
  writeFileSync(process.argv[1], size);
  process.stdout.write('GRID ' + size + '\r\n');
}
setInterval(measure, 40);
measure();
process.stdin.on('data', (bytes) => {
  const key = bytes.toString();
  if (key === 'm') process.stdout.write('\x1b[?1000h\x1b[?1006h');
  else if (key === 'n') process.stdout.write('\x1b[?1000l\x1b[?1006l');
  else if (key.includes('\x1b[<')) process.stdout.write('MOUSE REPORT\r\n');
  else if (key === 'h') {
    for (let index = 0; index < 20; index++) process.stdout.write('HISTORY ' + index + '\r\n');
  } else if (key === 'z') process.stdout.write('\x1b[?1000l\x1b[?1006l\x1b[?1049hALT READY');
  else if (/\x1b(?:\[|O)[AB]/.test(key)) process.stdout.write('WHEEL REPORT');
  else if (key === 'q') process.stdout.write('\x1b[?1049l');
  else if (!key.startsWith('\x1b')) process.stdout.write('INPUT ' + key + '\r\n');
});
`;

export async function sizeWindow(app, width, height) {
  const [actualWidth, actualHeight] = await app.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setContentSize(size.width, size.height);
      return window.getContentSize();
    },
    { width, height },
  );
  const page = await app.firstWindow();
  await page.waitForFunction(
    ([w, h]) => Math.abs(window.innerWidth - w) <= 1 && Math.abs(window.innerHeight - h) <= 1,
    [actualWidth, actualHeight],
    { timeout: WAIT },
  );
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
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
  localSize = LOCAL_SIZE,
  remoteSize = [910, 575],
  legacy = false,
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
    const controllerEnv = legacy ? { ...SSH_ENV, FAKE_SSH_LINK_MINOR_11: '1' } : SSH_ENV;
    controller = await startServer('size-controller', {
      electronProfile: true,
      serverEnv: controllerEnv,
    });
    await host.c2.call('serverSettings.patch', { patch: { networkSelfName: 'Studio' } });
    await controller.c2.call('serverSettings.patch', { patch: { networkSelfName: 'Laptop' } });
    setProfileTheme(host.userData, theme);
    setProfileTheme(controller.userData, theme);
    local = await launchApp({ userDataDir: host.userData, openFolder: false, env: SSH_ENV });
    remote = await launchApp({
      userDataDir: controller.userData,
      openFolder: false,
      env: controllerEnv,
    });
    await sizeWindow(local.app, ...localSize);
    await sizeWindow(remote.app, ...remoteSize);
    await Promise.all(
      [local.page, remote.page].map((page) =>
        page.evaluate(() => {
          window.__terms = {};
        }),
      ),
    );

    writeFileSync(
      join(host.work, 'size-note.txt'),
      'Switch back to the terminal to see the shared grid.',
    );
    const measurement = join(host.work, '.last-grid');
    const { sessionId } = await host.c2.call('sessions.create', {
      agentId: 'conduit:command',
      home: host.work,
      name: 'Shared sizing fixture',
      command: { command: process.execPath, args: ['-e', PROGRAM, measurement] },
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
      machineName: bName,
      programGrid: () => (existsSync(measurement) ? readFileSync(measurement, 'utf8') : null),
      async relaunchLocal() {
        await closeApp(local.app, local.page);
        local = await launchApp({ userDataDir: host.userData, openFolder: false, env: SSH_ENV });
        return local;
      },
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

/** Every size the program has printed, oldest first. */
const programGrids = async (page, key) =>
  (await logicalLines(page, key))?.flatMap((line) =>
    [...line.matchAll(/GRID (\d+x\d+)/g)].map((m) => m[1]),
  ) ?? [];

async function focusVisibleTerminal(pane, diagnostics) {
  const point = await pane.evaluate((node) => {
    const screen = node.querySelector('.xterm-screen');
    const scroller = node.querySelector('.terminal-grid-scroll');
    if (!screen || !scroller) return null;
    const grid = screen.getBoundingClientRect();
    const viewport = scroller.getBoundingClientRect();
    const left = Math.max(grid.left, viewport.left, 0);
    const top = Math.max(grid.top, viewport.top, 0);
    const right = Math.min(grid.right, viewport.right, window.innerWidth);
    const bottom = Math.min(grid.bottom, viewport.bottom, window.innerHeight);
    const bounds = {
      pane: node.getBoundingClientRect().toJSON(),
      grid: grid.toJSON(),
      viewport: viewport.toJSON(),
    };
    if (right <= left || bottom <= top) return { terminal: false, bounds };
    const x = (left + right) / 2;
    const y = (top + bottom) / 2;
    const hit = document.elementFromPoint(x, y);
    return {
      x,
      y,
      bounds,
      hit: hit?.getAttribute('class'),
      terminal: hit?.closest('.xterm') === screen.closest('.xterm'),
    };
  });
  assert(
    point?.terminal,
    `the click target is outside the visible xterm: ${JSON.stringify(point)}`,
  );
  await pane.page().mouse.click(point.x, point.y);
  const focused = await pane
    .locator('.xterm-helper-textarea')
    .evaluate((node) => node === document.activeElement);
  if (!focused) {
    const detail = diagnostics ? await diagnostics() : JSON.stringify(point);
    throw new Error(`the click did not focus the terminal: ${detail}`);
  }
}

async function terminalRows(pane, key) {
  return pane.evaluate((node, id) => {
    const term = window.__terms?.[id];
    const screen = node.querySelector('.xterm-screen');
    const viewport = node.querySelector('.terminal-grid-scroll');
    if (!term || !screen || !viewport) return null;
    const grid = screen.getBoundingClientRect();
    const area = viewport.getBoundingClientRect();
    const rowHeight = grid.height / term.rows;
    const top = Math.max(area.top, 0);
    const bottom = Math.min(area.top + viewport.clientHeight, window.innerHeight);
    const contains = (row) => {
      const rowTop = grid.top + row * rowHeight;
      return rowHeight > 0 && rowTop >= top - 1 && rowTop + rowHeight <= bottom + 1;
    };
    return {
      first: contains(0),
      cursor: contains(term.buffer.active.cursorY),
      scrollTop: viewport.scrollTop,
      scrollHeight: viewport.scrollHeight,
      clientHeight: viewport.clientHeight,
    };
  }, key);
}

async function assertMirrorRows(pane, key) {
  const viewport = pane.locator('.terminal-grid-scroll');
  const atBottom = async () => {
    const rows = await terminalRows(pane, key);
    return rows && rows.cursor && rows.scrollTop + rows.clientHeight >= rows.scrollHeight - 1;
  };
  assert(
    await pollUntil(atBottom, WAIT, 30),
    `the mirror opens with its cursor visible at the bottom: ${JSON.stringify(await terminalRows(pane, key))}`,
  );
  const opened = await terminalRows(pane, key);
  assert(
    opened && opened.scrollHeight > opened.clientHeight && !opened.first,
    `the fixture must crop at least one row while following the cursor: ${JSON.stringify(opened)}`,
  );
  const box = await viewport.boundingBox();
  assert(box, 'the mirror viewport is visible');
  await pane.page().mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await pane.page().mouse.wheel(0, -(box.height * 2));
  assert(
    await pollUntil(async () => (await terminalRows(pane, key))?.first, WAIT, 30),
    `wheel reaches row 1 of the mirror: ${JSON.stringify(await terminalRows(pane, key))}`,
  );
  await viewport.focus();
  await pane.page().keyboard.press('End');
  assert(await pollUntil(atBottom, WAIT, 30), 'keyboard End brings the cursor back into view');
  await pane.page().keyboard.press('Home');
  assert(
    await pollUntil(async () => (await terminalRows(pane, key))?.first, WAIT, 30),
    'keyboard Home reaches row 1 of the mirror',
  );
  await pane.page().keyboard.press('End');
  assert(await pollUntil(atBottom, WAIT, 30), 'the mirror is back at the bottom before typing');
  assert(
    await pane.getByRole('button', { name: 'Use this size' }).isVisible(),
    'scrolling keeps the grid mirrored',
  );
}

async function assertCursorRow(pane, key) {
  assert(
    await pollUntil(async () => (await terminalRows(pane, key))?.cursor, WAIT, 30),
    `typing keeps the cursor row visible: ${JSON.stringify(await terminalRows(pane, key))}`,
  );
}

async function run() {
  const h = await launchSharedSize();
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
  const diagnostics = async () => {
    const [localGrid, remoteGrid, pty, localMirror, remoteMirror, typed, remotePaneState] =
      await Promise.all([
        sizeOfLocal(),
        sizeOfRemote(),
        lastProgramGrid(local.page, sessionId),
        mirrors(localPane),
        mirrors(remotePane),
        visibleLines(local.page, sessionId),
        remotePane.evaluate((pane) => {
          const active = document.activeElement;
          const note = pane.querySelector('.remote-pane-note')?.textContent?.trim() ?? '';
          const claim = pane.querySelector('.terminal-size-hint button');
          const frozen = pane.classList.contains('remote-pane--frozen');
          const terminal = pane.querySelector('.xterm-helper-textarea');
          return {
            activeElement: active
              ? {
                  tag: active.tagName,
                  classes: active.getAttribute('class'),
                  label: active.getAttribute('aria-label'),
                  isTerminal: active === terminal,
                }
              : null,
            ready: terminal !== null && !frozen && note === '',
            drive: note || (claim ? claim.textContent : terminal ? 'Writable terminal' : null),
            note,
            frozen,
          };
        }),
      ]);
    const appView =
      h.host.c2.events
        .filter((event) => event.type === 'term.size' && event.data.sessionId === sessionId)
        .at(-1)?.data.owner ?? null;
    const lastDriveRefusal =
      readAudit(h.host.userData).findLast((event) => event.kind === 'drive.refused') ?? null;
    return JSON.stringify({
      localGrid,
      remoteGrid,
      pty,
      localMirror,
      remoteMirror,
      appView,
      input: typed?.findLast((line) => line.startsWith('INPUT')) ?? null,
      ...remotePaneState,
      lastDriveRefusal,
    });
  };
  const clickClaim = async (pane) => {
    const button = pane.getByRole('button', { name: 'Use this size', exact: true });
    const [buttonBox, paneBox, gridBox, scrollerBox] = await Promise.all([
      button.boundingBox(),
      pane.boundingBox(),
      pane.locator('.xterm-screen').boundingBox(),
      pane.locator('.terminal-grid-scroll').boundingBox(),
    ]);
    assert(
      buttonBox &&
        paneBox &&
        gridBox &&
        scrollerBox &&
        buttonBox.x >= paneBox.x &&
        buttonBox.x + buttonBox.width <= paneBox.x + paneBox.width &&
        buttonBox.y >= paneBox.y &&
        buttonBox.y + buttonBox.height <= Math.max(scrollerBox.y, gridBox.y),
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

    const localBox = await localPane.locator('.terminal-grid-scroll').boundingBox();
    const remoteBox = await remotePane.locator('.terminal-grid-scroll').boundingBox();
    assert(
      localBox &&
        remoteBox &&
        (localBox.width > remoteBox.width + 140 || localBox.height > remoteBox.height + 120),
      `fixture must offer distinct grids: local=${JSON.stringify(localBox)} remote=${JSON.stringify(remoteBox)}`,
    );
    phase('only typing takes the grid');
    await assertMirrorRows(remotePane, remoteKey);
    await focusVisibleTerminal(remotePane, diagnostics);
    const firstKey = Date.now();
    await remote.page.keyboard.press('a');
    const claimed = await pollUntil(
      async () => {
        const [left, right] = await Promise.all([sizeOfLocal(), sizeOfRemote()]);
        return left !== initial && left === right;
      },
      Math.max(0, 500 - (Date.now() - firstKey)),
      15,
    );
    if (!claimed)
      throw new Error(`the remote claim did not converge within 500 ms: ${await diagnostics()}`);
    const small = await sizeOfRemote();
    // A second size would come with the frame that draws the hint away.
    await remote.page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    const settled = await sizeOfRemote();
    const announced = () =>
      h.host.c2.events
        .filter((event) => event.type === 'term.size' && event.data.sessionId === sessionId)
        .map((event) => `${event.data.size.cols}x${event.data.size.rows}`)
        .filter((size, index, all) => size !== all[index - 1]);
    await pollUntil(
      async () =>
        (await lastProgramGrid(local.page, sessionId)) === settled &&
        announced().at(-1) === settled,
      WAIT,
      30,
    );
    const sizes = await programGrids(local.page, sessionId);
    assert(
      sizes.join() === `${initial},${settled}` && announced().slice(-2).join() === sizes.join(),
      `taking the size resizes the program once: it saw ${sizes.join(', ')}; the server announced ${announced().join(', ')}`,
    );
    assert(
      await pollUntil(
        async () => (await lastProgramGrid(local.page, sessionId)) === small,
        WAIT,
        30,
      ),
      'the program saw the remote grid',
    );
    await assertCursorRow(remotePane, remoteKey);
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

    await focusVisibleTerminal(localPane, diagnostics);
    await local.page.keyboard.press('b');
    if (!(await gridsAgree(initial)))
      throw new Error(
        `the local claim did not restore its full grid within 500 ms: ${await diagnostics()}`,
      );
    assert(
      await pollUntil(
        async () => (await lastProgramGrid(local.page, sessionId)) === initial,
        WAIT,
        30,
      ),
      `the program did not reach the full local grid after the hint disappeared: ${await diagnostics()}`,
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

    phase('a background terminal takes the grid before parsing output');
    await showRightView(remote.page, 'files');
    const tree = remote.page.getByRole('tree', { name: `Files on ${h.machineName}` });
    await tree
      .locator('.remote-files__label', { hasText: /^size-note\.txt$/ })
      .click({ timeout: WAIT });
    await remotePane.waitFor({ state: 'hidden', timeout: WAIT });
    await sizeWindow(local.app, 1460, 810);
    assert(
      await pollUntil(
        async () => {
          const size = await sizeOfLocal();
          return (
            size !== initial &&
            size === (await sizeOfRemote()) &&
            size === (await lastProgramGrid(remote.page, remoteKey))
          );
        },
        WAIT,
        30,
      ),
      'hidden mirror resized before reading the new PTY output',
    );
    await remote.page.keyboard.press('Control+Backquote');
    await remotePane.waitFor({ state: 'visible', timeout: WAIT });
    assert(
      await remotePane
        .locator('.xterm-helper-textarea')
        .evaluate((node) => node === document.activeElement),
      'Ctrl+Backquote focuses the remote terminal from its file tab',
    );
    await focusVisibleTerminal(localPane, diagnostics);
    await local.page.keyboard.press('z');
    assert(
      await pollUntil(
        async () =>
          (await logicalLines(remote.page, remoteKey))?.some((line) => line.includes('ALT READY')),
        WAIT,
        30,
      ),
      'the mirror received the alternate buffer',
    );
    await focusVisibleTerminal(remotePane, diagnostics);
    await remote.page.mouse.wheel(0, 160);
    assert(
      await pollUntil(
        async () =>
          (await logicalLines(local.page, sessionId))?.some((line) =>
            line.includes('WHEEL REPORT'),
          ),
        WAIT,
        30,
      ),
      'xterm forwarded the alternate-buffer wheel as a cursor report',
    );
    assert(await mirrors(remotePane), 'alternate-buffer wheel left the remote as a mirror');
    await focusVisibleTerminal(localPane, diagnostics);
    await local.page.keyboard.press('q');
    await sizeWindow(local.app, ...LOCAL_SIZE);
    assert(
      await pollUntil(() => h.programGrid() === initial, WAIT, 30),
      'returned to the original full grid',
    );

    phase('a mirror can resize, focus and report mouse input without changing the PTY');
    await local.page.keyboard.press('m');
    await remote.page.waitForFunction(
      (id) => window.__terms?.[id]?.modes.mouseTrackingMode === 'vt200',
      remoteKey,
      { timeout: WAIT },
    );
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
    await focusVisibleTerminal(remotePane, diagnostics);
    await remote.page.mouse.wheel(0, 160);
    assert(
      await pollUntil(
        async () =>
          (await logicalLines(local.page, sessionId))?.some((line) =>
            line.includes('MOUSE REPORT'),
          ),
        WAIT,
        30,
      ),
      'the mirror reported mouse input to the application',
    );
    assert(await gridsAgree(before), 'mirror interactions preserved both grids');
    assert(
      (await lastProgramGrid(local.page, sessionId)) === before,
      'mirror interactions preserved the program grid',
    );

    phase('a wide grid scrolls by wheel and by keyboard');
    await focusVisibleTerminal(localPane, diagnostics);
    await local.page.keyboard.press('n');
    await remote.page.waitForFunction(
      (id) => window.__terms?.[id]?.modes.mouseTrackingMode === 'none',
      remoteKey,
      { timeout: WAIT },
    );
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
    await remote.page.evaluate((id) => {
      window.__sizeBeforeReconnect = window.__terms?.[id];
    }, remoteKey);
    const supervisor = () => {
      const found = ownHc(controller.userData, ['get', controller.names.supervisorName, '--json'], {
        timeout: 5_000,
      });
      return found.status === 0 ? found.json() : null;
    };
    const oldSupervisor = supervisor();
    assert(
      oldSupervisor?.state === 'live' &&
        oldSupervisor.labels?.['conduit.instance'] === controller.names.instance,
      'the mirror supervisor must be visible to the app’s instance subscription',
    );
    await controller.c2.call('server.restart', { reason: 'user' }).catch((error) => {
      if (!controller.c2.closed) throw error;
    });
    assert(await pollUntil(() => controller.c2.closed, WAIT, 30), 'mirror server stopped');
    assert(
      await pollUntil(
        () => {
          const current = supervisor();
          return current?.state === 'live' && current.address !== oldSupervisor.address;
        },
        45_000,
        500,
      ),
      'the app did not start a replacement mirror supervisor',
    );
    const replacement = await appServerClient(controller.userData);
    try {
      await remote.page.waitForFunction(
        (id) => {
          const current = window.__terms?.[id];
          return current && current !== window.__sizeBeforeReconnect;
        },
        remoteKey,
        { timeout: WAIT },
      );
      assert(
        await pollUntil(
          async () => (await sizeOfRemote()) === finalSize && (await mirrors(remotePane)),
          WAIT,
          30,
        ),
        'the reconnected mirror adopted the owner grid',
      );
    } finally {
      replacement.close();
    }
    assert((await sizeOfLocal()) === finalSize, 'mirror server restart preserved grid');
    assert(
      await pollUntil(
        async () => (await lastProgramGrid(local.page, sessionId)) === finalSize,
        WAIT,
        30,
      ),
      'mirror restart preserved the program grid',
    );

    phase('a single remaining window adopts again on relaunch');
    await closeApp(remote.app, remote.page);
    const relaunched = await h.relaunchLocal();
    // Install the probe before restored panes mount in the relaunched renderer.
    await relaunched.page.addInitScript(() => {
      window.__terms = {};
    });
    await relaunched.page.reload({ waitUntil: 'domcontentloaded' });
    const restored = relaunched.page.locator(`[data-sessionid="${sessionId}"] .termpane-wrap`);
    if (!(await restored.isVisible()))
      await relaunched.page
        .getByText('Shared sizing fixture', { exact: true })
        .first()
        .click({ timeout: WAIT });
    await restored.locator('.xterm').waitFor({ timeout: WAIT });
    const beforeRelaunchResize = h.host.c2.events.length;
    await sizeWindow(relaunched.app, 1350, 760);
    assert(
      await pollUntil(
        async () => {
          const grid = h.programGrid();
          const event = h.host.c2.events
            .slice(beforeRelaunchResize)
            .findLast((item) => item.type === 'term.size' && item.data.sessionId === sessionId);
          return (
            grid &&
            grid !== finalSize &&
            grid === (await terminalGrid(relaunched.page, sessionId)) &&
            !(await mirrors(restored)) &&
            event?.data.owner.owner === 'you' &&
            grid === `${event.data.size.cols}x${event.data.size.rows}`
          );
        },
        WAIT,
        30,
      ),
      'relaunch alone adopted a new grid without input',
    );
  } finally {
    await h.cleanup();
  }
}

async function runLegacy() {
  const h = await launchSharedSize({ legacy: true });
  try {
    phase('minor 11 refits on the first counted input after a mirror resizes');
    const { local, remote, remotePane, sessionId, remoteKey } = h;
    await assertMirrorRows(remotePane, remoteKey);
    await focusVisibleTerminal(remotePane);
    await remote.page.keyboard.press('a');
    assert(
      await pollUntil(
        async () => {
          const grid = await terminalGrid(remote.page, remoteKey);
          return (
            grid &&
            grid === (await lastProgramGrid(local.page, sessionId)) &&
            !(await remotePane.getByRole('button', { name: 'Use this size' }).isVisible())
          );
        },
        WAIT,
        30,
      ),
      'legacy claim reached the PTY',
    );
    await assertCursorRow(remotePane, remoteKey);
    const before = await terminalGrid(remote.page, remoteKey);
    await sizeWindow(remote.app, 1180, 700);
    await remote.page.keyboard.press('b');
    assert(
      await pollUntil(
        async () => {
          const grid = await terminalGrid(remote.page, remoteKey);
          return grid && grid !== before && grid === (await lastProgramGrid(local.page, sessionId));
        },
        WAIT,
        30,
      ),
      'legacy resize reached the console on the next key',
    );
    await assertCursorRow(remotePane, remoteKey);
  } finally {
    await h.cleanup();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await run();
    await runLegacy();
    await finishScenario(0);
  } catch (error) {
    console.error(error);
    await finishScenario(1);
  }
}
