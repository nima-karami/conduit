import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupProfiles,
  finishScenario,
  logicalLines,
  phase,
  pollUntil,
  profileDir,
} from '../../harness.mjs';
import { askingAgent } from '../../helpers/asking-agent.mjs';
import { isolatedHome } from '../../helpers/conduit-mcp-helpers.mjs';
import { machineOption } from '../../helpers/machine-option.mjs';
import { ECHO_AGENT, startServer } from '../../helpers/net-helpers.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';
import { auditTextFit } from '../../visual/text-fit.mjs';

const names = {
  signIn: 'Sign in',
  addMachine: 'Add a machine',
  openAgent: 'Open an agent',
  attention: 'Answer under the bell',
  share: 'Share',
  startAgent: 'Start an agent',
  library: 'Approve a Library change',
};

async function tabTo(page, target, label, key = 'Tab') {
  await target.waitFor({ state: 'visible' });
  for (let step = 0; step < 120; step++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    const terminalOwnsFocus = await page.evaluate(() =>
      document.activeElement?.classList.contains('xterm-helper-textarea'),
    );
    await page.keyboard.press(terminalOwnsFocus ? 'Control+`' : key);
  }
  throw Error(`Tab could not reach ${label}`);
}

async function keyboardActivate(page, target, label) {
  await tabTo(page, target, label);
  await page.keyboard.press('Enter');
}

/** A list is one tab stop: the arrows move inside it. */
async function openFromList(page, list, name, cursor, attribute) {
  await tabTo(page, list, name);
  await page.keyboard.press('Home');
  const at = list.locator(cursor);
  for (let i = 0; i < 20 && (await at.getAttribute(attribute)) !== name; i++)
    await page.keyboard.press('ArrowDown');
  assert.equal(await at.getAttribute(attribute), name);
  await page.keyboard.press('Enter');
}

async function audit(page, width, label, failures) {
  const horizontal = await page.evaluate(() => {
    const { documentElement } = document;
    const panes = [];
    for (const element of document.querySelectorAll('*')) {
      if (!element.clientWidth || element.scrollWidth <= element.clientWidth + 1) continue;
      if (!element.checkVisibility({ visibilityProperty: true })) continue;
      if (!['auto', 'scroll'].includes(getComputedStyle(element).overflowX)) continue;
      // A section's tabs are a strip that is meant to scroll sideways.
      if (element.matches('.dash__headtabs')) continue;
      panes.push({
        element: element.localName,
        label: element.getAttribute('aria-label'),
        classes: [...element.classList].slice(0, 3),
        available: element.clientWidth,
        content: element.scrollWidth,
      });
    }
    return { width: innerWidth, page: documentElement.scrollWidth, panes };
  });
  assert.equal(horizontal.width, width);
  const text = await auditTextFit(page);
  if (horizontal.page > width || horizontal.panes.length || text.length)
    failures.push({ label, width, horizontal, text });
}

async function inventory(page, label, failures) {
  const errors = await page.evaluate(() => {
    const prohibited =
      /\b(?:secret(?: key)?|API key|private key|passphrase|password|broker address|server address|device ID|config(?:uration)? (?:file|path)|JSON)\b/i;
    const found = [];
    for (const control of document.querySelectorAll('input, textarea, select, [role="textbox"]')) {
      if (
        control.matches('[type="hidden"]') ||
        !control.checkVisibility({ visibilityProperty: true })
      )
        continue;
      const referenced = (control.getAttribute('aria-labelledby') ?? '').split(/\s+/);
      const labels = [
        ...Array.from(control.labels ?? [], (label) => label.textContent),
        ...referenced.map((id) => document.getElementById(id)?.textContent),
        ...['aria-label', 'placeholder', 'name', 'type'].map((key) => control.getAttribute(key)),
      ];
      const name = labels.find((value) => value && prohibited.test(value));
      if (name) found.push({ tag: control.localName, label: name });
    }
    const allowed = new Set([
      `curl -fsSL ${location.origin}/install | sh`,
      `irm ${location.origin}/install.ps1 | iex`,
      'conduit login',
      'conduit logout',
      'conduit status',
    ]);
    for (const node of document.querySelectorAll('code')) {
      if (!node.checkVisibility({ visibilityProperty: true })) continue;
      const command = node.innerText.trim().replace(/^\$\s*/, '');
      if (!/^(curl|irm|conduit|npm|npx|bash|sh|export)\s/.test(command)) continue;
      if (!allowed.has(command)) found.push({ tag: 'code', label: 'Unexpected setup command' });
    }
    return found;
  });
  if (errors.length) failures.push({ label, errors });
}

async function signIn({ page, github, origin }, check) {
  phase(names.signIn);
  await check(names.signIn);
  await keyboardActivate(page, github, 'Continue with GitHub');
  await page.waitForURL(`${origin}/`);
  await page.locator('.dash:not([hidden])').waitFor();
}
async function keyboardChoose(page, target, label) {
  await target.waitFor({ state: 'visible' });
  for (let step = 0; step < 30; step++) {
    if (
      await target.evaluate(
        (element) =>
          element === document.activeElement ||
          (!!element.id &&
            (document.activeElement?.getAttribute('aria-activedescendant') === element.id ||
              element.closest('[role="menu"]')?.getAttribute('aria-activedescendant') ===
                element.id)),
      )
    ) {
      await page.keyboard.press('Enter');
      return;
    }
    await page.keyboard.press('ArrowDown');
  }
  throw Error(`Arrow keys could not reach ${label}`);
}

const dashboardNav = (page) => page.getByRole('navigation', { name: 'Dashboard', exact: true });
const viewSwitch = (page, name) =>
  page
    .getByRole('radiogroup', { name: 'View', exact: true })
    .getByRole('radio', { name, exact: true });
async function section(page, name) {
  const nav = dashboardNav(page);
  if (!(await nav.isVisible())) {
    await keyboardActivate(
      page,
      page.getByRole('button', { name: 'Sections', exact: true }),
      'Sections',
    );
  }
  await navActivate(page, nav.getByRole('button', { name: new RegExp(`^${name}\\b`) }), name);
}
/** The wide side navigation is one tab stop, and the arrow keys move inside it. */
async function navActivate(page, target, label) {
  await target.waitFor({ state: 'visible' });
  if ((await target.getAttribute('tabindex')) !== '-1') {
    await keyboardActivate(page, target, label);
    return;
  }
  await tabTo(page, dashboardNav(page).locator('[aria-current="page"]'), 'the navigation');
  await page.keyboard.press('Home');
  await keyboardChoose(page, target, label);
}

async function addMachine({ page, newTab, cloud, joining, width }, check) {
  phase(names.addMachine);
  await section(page, 'Machines');
  await keyboardActivate(
    page,
    page.getByRole('button', { name: 'Add a machine', exact: true }),
    names.addMachine,
  );
  const dialog = page.getByRole('dialog', { name: 'Add a machine', exact: true });
  await dialog.getByText('Waiting', { exact: true }).waitFor();
  await dialog.getByText(`curl -fsSL ${cloud.origin}/install | sh`, { exact: true }).waitFor();
  await check('Install on Linux', page);
  await tabTo(page, dialog.getByRole('radio', { name: 'Linux', exact: true }), 'Linux');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await dialog.getByText(`irm ${cloud.origin}/install.ps1 | iex`, { exact: true }).waitFor();
  await check('Install on Windows', page);
  const { ok, value } = await joining.c2.call('network.join', { origin: cloud.origin });
  assert(ok, 'The test Engine could not begin a machine join');
  const tab = await newTab();
  try {
    await tab.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await tab.goto(value.verifyUrl);
    const connect = tab.getByRole('button', { name: 'Connect', exact: true });
    try {
      await connect.waitFor();
    } catch (error) {
      const artifacts = process.env.E2E_ARTIFACT_DIR;
      if (artifacts) {
        mkdirSync(artifacts, { recursive: true });
        const message = await tab
          .locator('body')
          .innerText()
          .catch(() => '');
        writeFileSync(join(artifacts, 'enrollment-page.txt'), message);
        await tab
          .screenshot({ path: join(artifacts, 'enrollment-page.png') })
          .catch((failure) => console.error(failure));
      }
      throw error;
    }
    await check('Connect the new machine', tab);
    await keyboardActivate(tab, connect, 'Connect');
    await tab.getByRole('heading', { name: /connected/i }).waitFor();
  } finally {
    await tab.close();
  }
  await keyboardActivate(
    page,
    dialog.getByRole('button', { name: 'Open', exact: true }),
    'Open the joined machine',
  );
  await dialog.waitFor({ state: 'detached' });
  await page.getByRole('region', { name: 'Access', exact: true }).waitFor();
  await check('Joined machine', page);
}

async function openAgent({ page, bName, remote, agentSession, agentName }, check) {
  phase(names.openAgent);
  // The agent started last brings the Editor once its machine has answered.
  await page.locator('.termpane:visible .xterm-screen').waitFor();
  if (await viewSwitch(page, 'Dashboard').isVisible()) {
    // The switch is in the top bar: backwards, so the way there never enters the terminal again.
    await tabTo(page, viewSwitch(page, 'Editor'), 'Editor', 'Shift+Tab');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
  } else if (!(await dashboardNav(page).isVisible())) {
    // The phone Editor has no app bar: Back in its header leads to the Dashboard.
    const back = page.getByRole('button', { name: 'Back', exact: true });
    await tabTo(page, back, 'Back', 'Shift+Tab');
    await page.keyboard.press('Enter');
    await dashboardNav(page).waitFor();
  }
  await section(page, 'Machines');
  const machines = page.getByRole('grid', { name: 'Machines', exact: true });
  await openFromList(page, machines, bName, '.machine-row[data-cursor]', 'data-name');
  const running = page.getByRole('tree', { name: 'Running', exact: true });
  const title = '.agent-row[data-cursor] .agent-row__title';
  await openFromList(page, running, agentName, title, 'title');
  const id = `machine:${remote}:${agentSession}`;
  assert(
    await pollUntil(
      async () => (await logicalLines(page, id))?.some((line) => line.includes('E2E-READY')),
      20_000,
    ),
    'S2.5: the keyboard selected the remote agent, but its terminal did not open at the test width',
  );
  await page.locator('.termpane:visible .xterm-screen').waitFor();
  await check('Open remote terminal', page);
}

async function answerAttention({ page, agent, width }, check) {
  phase(names.attention);
  const answered = await agent.ask(agent.typedThere, `keyboard-answer-${width}`);
  await keyboardActivate(
    page,
    page.getByRole('button', { name: 'Needs you, 1', exact: true }),
    'Needs you',
  );
  await check('Needs you list', page);
  await keyboardChoose(
    page,
    page.locator('.needs-dialog .needs-list').getByRole('option').first(),
    'Agent request',
  );
  const request = page.getByRole('region', { name: 'Agent request', exact: true });
  await check('Agent request', page);
  await keyboardActivate(
    page,
    request.getByRole('button', { name: 'Allow once', exact: true }),
    'Allow once',
  );
  assert.match(await answered(), /^(?!.*(denied|timeout|null))/);
}

async function shareMachine({ page, bName }, check) {
  phase(names.share);
  await section(page, 'People');
  await keyboardActivate(page, page.getByRole('button', { name: 'Invite', exact: true }), 'Invite');
  const dialog = page.getByRole('dialog', { name: 'Invite', exact: true });
  await keyboardActivate(
    page,
    dialog.getByRole('button', { name: 'Share something' }),
    'Share something',
  );
  await keyboardChoose(page, page.getByRole('menuitem', { name: bName }), bName);
  await check('Share a machine', page);
  await keyboardActivate(page, dialog.getByRole('button', { name: 'Copy link' }), 'Copy link');
  const link = dialog.getByRole('textbox', { name: 'Link', exact: true });
  await link.waitFor();
  assert(
    /^\/invite\/[\w-]+$/.test(new URL(await link.inputValue()).pathname),
    'Share did not produce an invite link',
  );
  await check('Share link', page);
  await keyboardActivate(page, dialog.getByRole('button', { name: 'Done', exact: true }), 'Done');
}

async function startAgent({ page, peer, bName }, check) {
  phase(names.startAgent);
  const before = new Set((await peer.c2.call('events.subscribe')).sessions.map(({ id }) => id));
  await section(page, 'Agents');
  await keyboardActivate(
    page,
    page.getByRole('button', { name: 'New agent', exact: true }),
    'New agent',
  );
  const dialog = page.getByRole('dialog', { name: 'New agent', exact: true });
  await keyboardActivate(
    page,
    dialog.getByRole('button', { name: 'Machine', exact: true }),
    'Machine',
  );
  await keyboardChoose(page, machineOption(page, bName), bName);
  await keyboardActivate(page, dialog.getByRole('button', { name: 'Agent', exact: true }), 'Agent');
  await keyboardChoose(page, page.getByRole('menuitem', { name: /^(Echo|e2e-echo)$/ }), 'Echo');
  await keyboardActivate(
    page,
    dialog.getByRole('button', { name: 'Browse', exact: true }),
    'Browse',
  );
  const folders = page.getByRole('dialog', { name: 'Choose a folder' });
  await check('Remote folder browser', page);
  await keyboardActivate(
    page,
    folders.getByRole('button', { name: 'Choose', exact: true }),
    'Choose folder',
  );
  await check('New agent dialog', page);
  await keyboardActivate(page, dialog.getByRole('button', { name: 'Start', exact: true }), 'Start');
  assert(
    await pollUntil(async () => {
      const { sessions } = await peer.c2.call('events.subscribe');
      return sessions.some(
        ({ id, status, agentId }) =>
          !before.has(id) && status === 'running' && agentId === ECHO_AGENT,
      );
    }, 20_000),
    'Start did not open a new running session',
  );
}

async function libraryApi(page, network, method, path, body) {
  const response = await page.evaluate(
    async ({ network, method, path, body }) => {
      const result = await fetch(`/v2/library/${encodeURIComponent(network)}/${path}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      return result.json();
    },
    { network, method, path, body },
  );
  assert(response.ok, 'The fixture could not prepare a Library change');
  return response.value;
}

async function approveLibrary({ page, owner, width }, check) {
  phase(names.library);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  try {
    await page.keyboard.press('ControlOrMeta+,');
    await keyboardActivate(
      page,
      page.getByRole('button', { name: 'Account', exact: true }),
      'Account',
    );
    const account = page.getByRole('region', { name: 'Account', exact: true });
    await keyboardActivate(
      page,
      account.getByRole('button', { name: 'Passkey', exact: true }),
      'Register passkey',
    );
    await account.getByRole('button', { name: /^Remove passkey / }).waitFor();
    await page.keyboard.press('Escape');
    const back = page.getByRole('button', { name: 'Back to Conduit', exact: true });
    // On a phone the first Escape goes up one level, to the list of sections.
    if (await back.isVisible()) await keyboardActivate(page, back, 'Back to Conduit');
    const current = await libraryApi(page, owner.network, 'GET', 'current');
    const change = await libraryApi(page, owner.network, 'POST', 'changes', {
      id: randomUUID(),
      base: current?.n ?? 0,
      reason: `Keyboard review at ${width} px`,
      files: [
        {
          kind: 'put',
          path: `Keyboard-${width}.md`,
          content: { text: '# Review\n' },
          previous: null,
        },
      ],
    });
    await section(page, 'Library');
    // The tabs are one tab stop; the arrow that moves to the next one opens it.
    await tabTo(page, page.getByRole('tab', { name: 'Files', exact: true }), 'Library tabs');
    await page.keyboard.press('ArrowRight');
    const row = page.locator(`.lib-row[data-change="${change.id}"]`);
    await keyboardActivate(
      page,
      row.getByRole('button', { name: 'Review', exact: true }),
      'Review the change',
    );
    const approve = page.getByRole('button', { name: 'Approve', exact: true });
    await approve.waitFor();
    await check('Library change review', page);
    await keyboardActivate(page, approve, 'Approve');
    await approve.waitFor({ state: 'hidden' });
    assert.equal(
      (await libraryApi(page, owner.network, 'GET', `changes/${change.id}`)).state,
      'approved',
    );
  } finally {
    await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
    await cdp.detach();
  }
}

async function drive(fixture) {
  const { cloud, owner, peer, bName, remote } = fixture;
  const width = Number(process.env.CONDUIT_E2E_NETWORK_WIDTH ?? 390);
  const layout = [];
  const setupFields = [];
  const audited = [];
  const joining = await startServer('keyboard-joining', {
    serverEnv: {
      ...isolatedHome(profileDir('keyboard-joining-home')).env,
      CONDUIT_CLOUD_ORIGIN: cloud.origin,
      CONDUIT_E2E: '1',
    },
  });
  try {
    await joining.c2.call('machine.change', { set: 'name', to: 'Keyboard computer' });
    const agent = await askingAgent(fixture);
    const agentName = 'Keyboard echo';
    const { sessionId: agentSession } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name: agentName,
    });
    assert((await peer.c2.call('sessions.start', { sessionId: agentSession })).ok);
    await webAccount(
      'network-keyboard-matrix',
      async (web) => {
        const { page } = web;
        await page.setViewportSize({ width, height: 844 });
        page.setDefaultTimeout(10_000);
        const check = async (label, current = page) => {
          await audit(current, width, label, layout);
          await inventory(current, label, setupFields);
          audited.push(label);
        };
        await signIn(web, check);
        await addMachine({ ...web, cloud, joining, width }, check);
        await shareMachine({ page, bName }, check);
        await answerAttention({ page, agent, width }, check);
        await approveLibrary({ page, owner, width }, check);
        await startAgent({ page, peer, bName }, check);
        // Last: it is the one flow that works inside the Editor.
        await openAgent({ page, bName, remote, agentSession, agentName }, check);
      },
      cloud,
    );
    assert.deepEqual(setupFields, []);
    assert.deepEqual(layout, []);
  } finally {
    const artifacts = process.env.E2E_ARTIFACT_DIR;
    if (artifacts) {
      mkdirSync(artifacts, { recursive: true });
      writeFileSync(
        join(artifacts, 'keyboard-matrix-audit.json'),
        JSON.stringify(
          {
            width,
            audited,
            clipping: layout.map(({ label, horizontal, text }) => ({
              label,
              horizontal,
              text,
            })),
            setupFields,
          },
          null,
          2,
        ),
      );
    }
    await cleanupProfiles({ server: joining });
  }
}

let code = 0;
try {
  await twoEngineDirectory('network-keyboard-matrix', drive, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
