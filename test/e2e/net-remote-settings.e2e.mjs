import { spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';
export const REMOTE_SETTINGS_SCENES = [
  'settings-picker',
  'settings-picker-open',
  'settings-machine-general',
  'settings-machine-loading',
  'settings-machine-failed',
  'settings-machine-offline',
  'settings-machine-old',
  'settings-machine-stale',
  'settings-machine-unsaved',
  'settings-machine-agents-file',
  'settings-machine-confirm',
  'settings-library-machine',
];

const SCENARIO_PATH = fileURLToPath(import.meta.url);
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const FAKE_SSH = join(REPO, 'test', 'e2e', 'fixtures', 'fake-ssh.cjs');
const PROXY = '--remote-settings-ssh-fixture';
const main = process.argv[1] && resolve(process.argv[1]) === SCENARIO_PATH;
const proxy = main && process.argv[2] === PROXY;
const WAIT_MS = 25_000;

const { assert, captureHiddenWindow, cleanupProfiles, closeApp, finishScenario, launchApp, phase } =
  proxy ? {} : await import('./harness.mjs');
const { until } = proxy ? {} : await import('./conduit-mcp-helpers.mjs');
const { networkState, startServerPair } = proxy ? {} : await import('./net-helpers.mjs');
const { linkRequestPair } = proxy ? {} : await import('./net-requests.e2e.mjs');

function encode(frame) {
  const body = Buffer.from(JSON.stringify(frame));
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(body.length);
  return Buffer.concat([prefix, body]);
}

function frames(map) {
  let rest = Buffer.alloc(0);
  return new Transform({
    transform(chunk, _encoding, done) {
      rest = Buffer.concat([rest, chunk]);
      while (rest.length >= 4) {
        const end = rest.readUInt32BE() + 4;
        if (rest.length < end) break;
        const raw = rest.subarray(0, end);
        rest = rest.subarray(end);
        const frame = JSON.parse(raw.subarray(4));
        const next = map(frame);
        if (next) this.push(next === frame ? raw : encode(next));
      }
      done();
    },
  });
}

export function settingsLinkFixtureArgs(control, observed) {
  return JSON.stringify([SCENARIO_PATH, PROXY, control, observed]);
}

function settingsLinkFixture(control, observed, args) {
  if (!args.at(-1)?.includes("'--link-stdio'")) {
    appendFileSync(observed, 'update attempted\n');
    process.stderr.write('The Settings fixture does not install software.\n');
    process.exitCode = 255;
    return;
  }
  const child = spawn(process.execPath, [FAKE_SSH, ...args], {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const mode = () => readFileSync(control, 'utf8').trim();
  const minor = mode() === 'minor-14' ? 14 : null;
  const hello = (frame) =>
    frame.t === 'hello' && minor !== null
      ? { ...frame, protocol: { ...frame.protocol, minor } }
      : frame;

  // Keep the authenticated SSH stream during the entire scenario. Gate just the messages
  // whose timing would otherwise make the concurrent edit and the three error captures race.
  process.stdin
    .pipe(
      frames((frame) => {
        if (frame.t === 'policy.push' && mode() === 'record-policy') {
          appendFileSync(
            observed,
            `policy ${JSON.stringify({
              t: frame.t,
              id: frame.id,
              baseRev: frame.baseRev,
              assignments: frame.doc.assignments.map(({ point, assignment }) => ({
                point,
                profileId: assignment.profileId,
              })),
            })}\n`,
          );
        }
        if (frame.t !== 'config.req') return hello(frame);
        appendFileSync(observed, `${minor ?? 15} ${frame.op.op}\n`);
        const fault = mode();
        const get = frame.op.op === 'settings.get';
        if (get && fault === 'hold-read') return null;
        if (
          (get && fault === 'fail-read') ||
          (!get && frame.op.op === 'settings.set' && fault === 'fail-save')
        ) {
          process.stdout.write(
            encode({
              t: 'config.res',
              id: frame.id,
              ok: false,
              error: 'refused',
              message: get
                ? 'The machine could not read its settings.'
                : 'The machine could not save this change.',
            }),
          );
          return null;
        }
        return frame;
      }),
    )
    .pipe(child.stdin);
  child.stdout
    .pipe(
      frames((frame) => {
        const fault = mode();
        if (frame.t === 'policy.pushed' && fault === 'record-policy') {
          appendFileSync(
            observed,
            `policy ${JSON.stringify({
              t: frame.t,
              id: frame.id,
              ok: frame.ok,
              rev: frame.rev,
              code: frame.code,
            })}\n`,
          );
        }
        return frame.t === 'config.changed' && fault === 'hold-changes' ? null : hello(frame);
      }),
    )
    .pipe(process.stdout);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(signal, () => child.kill(signal));
  }
  child.on('error', (error) => {
    console.error(error.message);
    process.exitCode = 127;
    process.stdin.destroy();
  });
  child.on('exit', (code) => {
    process.exitCode = code ?? 1;
    process.stdin.destroy();
  });
  child.stdin.on('error', (error) => {
    if (error.code !== 'EPIPE') throw error;
  });
}

const settings = (page) => page.getByRole('region', { name: 'Settings', exact: true });
const picker = (page) => settings(page).getByRole('combobox', { name: 'Settings machine' });
const autoResume = (page) =>
  settings(page).getByRole('button', { name: 'Resume automatically after a usage limit' });
const back = (page) => settings(page).getByRole('button', { name: 'Back to Conduit' });
const tab = (page, name) =>
  settings(page).getByRole('navigation').getByRole('button', { name, exact: true });
const openSettings = (page) => page.locator('.footbtn[title^="Settings"]').click();

async function visibleInsideViewport(page, locator, label) {
  await locator.waitFor({ state: 'visible' });
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  assert(
    box &&
      box.width > 0 &&
      box.height > 0 &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= viewport.width &&
      box.y + box.height <= viewport.height,
    `${label} is off-screen: ${JSON.stringify(box)} within ${JSON.stringify(viewport)}`,
  );
  assert(
    await locator.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return element.contains(
        document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
      );
    }),
    `${label} is covered`,
  );
}

async function selectMachine(page, name, keyboard = false) {
  await picker(page).waitFor();
  if (keyboard) {
    await picker(page).focus();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
  } else {
    await picker(page).click();
    await page.getByRole('option', { name: new RegExp(`^${name}`) }).click();
  }
  await settings(page)
    .getByRole('heading', { name: `General on ${name}`, exact: true })
    .waitFor();
}

async function waitForAutoResume(page, label, enabled = true) {
  await autoResume(page).filter({ hasText: label }).waitFor();
  assert(
    await until(async () => (await autoResume(page).isEnabled()) === enabled, WAIT_MS),
    `Expected ${label} to be ${enabled ? 'enabled' : 'disabled'}`,
  );
}

async function waitForStoredMode(server, mode) {
  assert(
    await until(
      async () => (await server.c2.call('events.subscribe')).settings.autoResume === mode,
      WAIT_MS,
    ),
    `The served settings did not reach ${mode}`,
  );
}

async function changeAutoResume(page, label, keyboard = false) {
  const button = autoResume(page);
  if (keyboard) {
    await button.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: label, exact: true }).waitFor();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
  } else {
    await button.click();
    await page.getByRole('menuitem', { name: label, exact: true }).click();
  }
}

async function selectStartLauncher(page, label) {
  await page.getByRole('button', { name: 'New agent', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New session' });
  await dialog.waitFor();
  const launcher = dialog.getByRole('radio', { name: label, exact: true });
  if (!(await launcher.isVisible())) {
    await dialog.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitemradio', { name: new RegExp(`^${label}`) }).waitFor();
    await page.keyboard.press('Escape');
  }
  await page.keyboard.press('Escape');
}

function audits(server) {
  const log = join(server.userData, 'network', 'audit.jsonl');
  return existsSync(log)
    ? readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
}

async function activity(server, machineId) {
  const response = await server.c2.call('mcp.fromRenderer', {
    windowId: 1,
    message: {
      type: 'mcp:activity:get',
      requestId: 519,
      query: { action: 'config.set', machineId },
    },
  });
  return response.reply?.page?.rows ?? [];
}

export async function runRemoteSettings({
  theme,
  prepare = async () => {},
  capture = async () => {},
  scenes = [],
} = {}) {
  const work = mkdtempSync(join(tmpdir(), 'net-remote-settings-'));
  const control = join(work, 'mode');
  const observed = join(work, 'frames');
  const setMode = (value) => writeFileSync(control, value);
  const show = (name, launched) =>
    scenes.includes(name) ? capture(name, launched) : Promise.resolve();
  setMode('');
  let pair;
  let own;
  let peer;
  try {
    pair = await startServerPair({
      electronProfile: true,
      serverEnv: {
        CONDUIT_SSH_PATH: process.execPath,
        CONDUIT_E2E_SSH_ARGS_PREFIX: settingsLinkFixtureArgs(control, observed),
      },
    });
    const { a, b } = pair;
    const lastSeenVersion = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version;
    for (const { userData } of [a, b]) {
      writeFileSync(
        join(userData, 'settings.json'),
        JSON.stringify({
          version: 1,
          settings: { theme, lastSeenVersion },
        }),
      );
    }
    const { aId, bId } = await linkRequestPair(a, b);
    const bName = (await networkState(a)).machines.find((m) => m.machine_id === bId)?.machine;
    assert(bName, 'B is missing from the dialed machines');
    const aName = (await networkState(a)).selfName;
    own = await launchApp({ userDataDir: a.userData, openFolder: false });
    peer = await launchApp({ userDataDir: b.userData, openFolder: false });
    await prepare(own);
    const page = own.page;
    await openSettings(page);
    await visibleInsideViewport(page, picker(page), 'machine picker');
    await show('settings-picker', own);
    await picker(page).click();
    await visibleInsideViewport(
      page,
      page.getByRole('listbox', { name: 'Settings machine' }),
      'machine listbox',
    );
    await show('settings-picker-open', own);
    await page.keyboard.press('Escape');

    if (scenes.includes('settings-machine-loading')) {
      setMode('hold-read');
      await selectMachine(page, bName);
      await settings(page).getByText(`Loading settings from ${bName}…`).waitFor();
      await show('settings-machine-loading', own);
      await back(page).click();
      setMode('');
      await openSettings(page);
    }

    setMode('fail-read');
    await selectMachine(page, bName, true);
    await settings(page).getByText('The machine could not read its settings.').waitFor();
    await show('settings-machine-failed', own);
    setMode('');
    await settings(page).getByRole('button', { name: 'Try again', exact: true }).click();
    await waitForAutoResume(page, 'Arm it');
    await show('settings-machine-general', own);

    const machineName = settings(page).getByRole('textbox', { name: 'Machine name' });
    const initialName = await machineName.inputValue();
    await machineName.fill('Name draft');
    await page.keyboard.press('Escape');
    const discardName = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' });
    await visibleInsideViewport(page, discardName, 'machine name discard confirmation');
    await page.keyboard.press('Escape');
    assert((await machineName.inputValue()) === 'Name draft', 'Cancel lost the machine-name draft');
    await back(page).click();
    await visibleInsideViewport(page, discardName, 'machine name discard confirmation on Back');
    await discardName.getByRole('button', { name: 'Discard changes' }).click();
    await settings(page).waitFor({ state: 'hidden' });
    await openSettings(page);
    await selectMachine(page, bName);
    await waitForAutoResume(page, 'Arm it');
    assert(
      (await machineName.inputValue()) === initialName,
      'Discard applied the machine-name draft',
    );

    phase('1. A sets auto-resume off by keyboard, and B displays and records the change');
    await changeAutoResume(page, 'Off', true);
    await waitForAutoResume(page, 'Off');
    await openSettings(peer.page);
    await waitForAutoResume(peer.page, 'Off');
    assert(
      !(await picker(peer.page).count()),
      'a machine that only controls B appeared in the picker',
    );
    assert(
      await until(
        async () => (await activity(b, aId)).some((row) => row.target === 'autoResume'),
        WAIT_MS,
      ),
      'B’s Activity did not record autoResume for A',
    );
    assert(
      audits(b).some(
        (row) => row.kind === 'config.set' && row.target === 'autoResume' && row.peerName === aName,
      ),
      'B’s audit did not name A and the changed key',
    );

    phase('2. Conflicts offer both choices, and a refused save can be retried');
    setMode('hold-changes');
    await changeAutoResume(peer.page, 'Ask me');
    await waitForAutoResume(peer.page, 'Ask me');
    await waitForStoredMode(b, 'ask');
    await changeAutoResume(page, 'Arm it');
    await visibleInsideViewport(
      page,
      settings(page).locator('.settings-conflict', { hasText: `Changed on ${bName}: Ask me` }),
      'settings conflict',
    );
    await show('settings-machine-stale', own);
    await settings(page)
      .getByRole('button', { name: `Use ${bName}’s` })
      .click();
    await waitForAutoResume(page, 'Ask me');
    if (!scenes.length) {
      await changeAutoResume(peer.page, 'Off');
      await waitForAutoResume(peer.page, 'Off');
      await waitForStoredMode(b, 'off');
      await changeAutoResume(page, 'Arm it');
      await settings(page).getByText(`Changed on ${bName}: Off`).waitFor();
      await settings(page).getByRole('button', { name: 'Apply mine' }).click();
      await waitForAutoResume(page, 'Arm it');
      await waitForAutoResume(peer.page, 'Arm it');
    }

    setMode('fail-save');
    await changeAutoResume(page, 'Off');
    await settings(page).getByText('Not saved. The machine could not save this change.').waitFor();
    await show('settings-machine-unsaved', own);
    setMode('');
    await settings(page).getByRole('button', { name: 'Try again', exact: true }).click();
    await waitForAutoResume(page, 'Off');

    await settings(page).getByRole('button', { name: 'MCP', exact: true }).click();
    const master = settings(page).getByRole('switch', {
      name: 'Let agents message each other and you',
    });
    await master.click();
    const confirm = page.getByRole('alertdialog', { name: 'Turn off Conduit MCP?' });
    await visibleInsideViewport(page, confirm, 'master switch confirmation');
    await show('settings-machine-confirm', own);
    await confirm.getByRole('button', { name: 'Turn off', exact: true }).click();
    assert(
      await until(async () => !(await b.c2.call('events.subscribe')).settings.conduitMcp, WAIT_MS),
      'B’s master switch stayed on',
    );

    phase('3. A saves B’s agents.json and B offers the new launcher');
    await tab(page, 'Agents and launchers').click();
    const editor = settings(page).getByRole('textbox', { name: 'agents.json' });
    assert(await until(() => editor.isEnabled(), WAIT_MS), 'B’s agents.json did not load');
    const original = await editor.inputValue();
    await editor.fill(`${original}
 `);
    await tab(page, 'Usage limits').click();
    const discard = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' });
    await visibleInsideViewport(page, discard, 'file discard confirmation');
    await page.keyboard.press('Escape');
    assert(
      (await editor.inputValue()) ===
        `${original}
 `,
      'Cancel lost the typed file text',
    );
    await tab(page, 'Usage limits').click();
    await discard.getByRole('button', { name: 'Cancel' }).waitFor();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await settings(page).getByRole('textbox', { name: 'limit-rules.json' }).waitFor();
    await tab(page, 'Agents and launchers').click();
    assert(await until(() => editor.isEnabled(), WAIT_MS), 'B’s agents.json did not reload');
    assert((await editor.inputValue()) === original, 'Discard kept the edited file text');

    const label = 'Linked echo';
    if (scenes.length) {
      if (scenes.includes('settings-machine-agents-file')) {
        await editor.fill(JSON.stringify([{ id: 'linked-echo', label, command: '' }], null, 2));
        await settings(page).getByRole('button', { name: 'Save', exact: true }).click();
        await settings(page)
          .getByText(/linked-echo: command must be a non-empty string/)
          .waitFor();
        await show('settings-machine-agents-file', own);
        await editor.fill(original);
      }
    } else {
      const agents = JSON.parse(original);
      await editor.fill(
        JSON.stringify([...agents, { ...agents[0], id: 'remote-settings-echo', label }], null, 2),
      );
      await settings(page).getByRole('button', { name: 'Save', exact: true }).click();
      assert(
        await until(async () => {
          const snapshot = await b.c2.call('events.subscribe');
          return snapshot.stores.agents.some((agent) => agent.label === label);
        }, WAIT_MS),
        'B’s agent registry did not reload',
      );
      await back(peer.page).click();
      await selectStartLauncher(peer.page, label);
    }
    await closeApp(peer.app, peer.page);

    await tab(page, 'Library').click();
    await settings(page).getByRole('button', { name: 'Show this computer’s library' }).waitFor();
    await show('settings-library-machine', own);
    await tab(page, 'General').click();
    await waitForAutoResume(page, 'Off');

    phase('4. A keeps B’s values read-only through a restart');
    await b.restart(async () => {
      await settings(page)
        .getByRole('button', { name: 'Reconnect', exact: true })
        .waitFor({ timeout: WAIT_MS });
      await waitForAutoResume(page, 'Off', false);
      await show('settings-machine-offline', own);
      await picker(page).click();
      await page.getByRole('option', { name: 'This computer', exact: true }).click();
      await picker(page).waitFor({ state: 'detached' });
    });
    await visibleInsideViewport(page, picker(page), 'picker after reconnect');
    await selectMachine(page, bName);
    await waitForAutoResume(page, 'Off');

    phase('5. A prompts to update a connected minor-14 peer before sending configuration');
    const refusedBefore = audits(b).filter((row) => row.kind === 'config.refused').length;
    await b.restart(async () => {
      await settings(page)
        .getByRole('button', { name: 'Reconnect', exact: true })
        .waitFor({ timeout: WAIT_MS });
      setMode('minor-14');
    });
    await settings(page)
      .getByText(`Update Conduit on ${bName} to manage it here.`)
      .waitFor({ timeout: WAIT_MS });
    await settings(page).getByRole('button', { name: 'Update', exact: true }).waitFor();
    await show('settings-machine-old', own);
    if (scenes.length) return;
    const update = settings(page).getByRole('button', { name: 'Update', exact: true });
    const updateDialog = page.getByRole('alertdialog', { name: `Update Conduit on ${bName}?` });
    const updateStarted = () => readFileSync(observed, 'utf8').includes('update attempted');
    await update.click();
    await visibleInsideViewport(page, updateDialog, 'old machine update confirmation');
    assert(
      await updateDialog
        .getByRole('button', { name: 'Cancel', exact: true })
        .evaluate((element) => document.activeElement === element),
      'Cancel did not receive focus in the update confirmation',
    );
    await page.keyboard.press('Enter');
    await updateDialog.waitFor({ state: 'hidden' });
    assert(!updateStarted(), 'Cancel sent an update to the peer');
    await update.click();
    await updateDialog.getByRole('button', { name: `Update ${bName}`, exact: true }).click();
    await settings(page)
      .getByText('This linked machine could not be updated.')
      .waitFor({ timeout: WAIT_MS });
    assert(updateStarted(), 'Confirm never reached the fixture’s update path');

    assert(
      !readFileSync(observed, 'utf8')
        .split('\n')
        .some((line) => line.startsWith('14 ')),
      'A sent a configuration frame to a minor-14 peer',
    );
    assert(
      audits(b).filter((row) => row.kind === 'config.refused').length === refusedBefore,
      'An older peer recorded a configuration refusal',
    );
  } finally {
    try {
      await cleanupProfiles({ app: own, server: pair?.a }, { app: peer, server: pair?.b });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
}

if (main) {
  if (proxy) {
    settingsLinkFixture(process.argv[3], process.argv[4], process.argv.slice(5));
  } else {
    const shots = process.env.CONDUIT_E2E_SHOTS;
    const theme = process.env.CONDUIT_E2E_THEME;
    try {
      await runRemoteSettings({
        theme,
        scenes: shots ? REMOTE_SETTINGS_SCENES : [],
        capture: async (name, { app }) => {
          const png = await captureHiddenWindow(app);
          assert(png, `No screenshot for ${name}`);
          mkdirSync(shots, { recursive: true });
          writeFileSync(join(shots, `${name}.png`), Buffer.from(png, 'base64'));
        },
      });
      await finishScenario(0);
    } catch (error) {
      console.error('[net-remote-settings]', error);
      await finishScenario(1);
    }
  }
}
