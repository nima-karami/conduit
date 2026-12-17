import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeAgentProfile, openFake, tapMcp } from './conduit-mcp-helpers.mjs';
import {
  assert,
  captureFailure,
  finishScenario,
  launchApp,
  logicalLines,
  phase,
  pollUntil,
  REPO,
} from './harness.mjs';
import { addSshMachine, appServerClient } from './net-app-helpers.mjs';
import { ECHO_AGENT, networkState, readAudit, startServer } from './net-helpers.mjs';

const WAIT_MS = 15_000;
const TITLES = ['Build service', 'Check integration tests', 'Review changes'];

export const REMOTE_AGENT_SCENES = [
  'links-agents-remote',
  'links-agents-offline',
  'links-agents-by-machine',
  'links-agents-view-menu',
  'links-agents-only-remote',
  'links-agents-no-match',
  'links-agents-row-menu',
  'links-remote-pane-offline',
  'links-remote-pane-ended',
];

export function linkedAgentsProfile(theme) {
  const dir = fakeAgentProfile('net-remote-agents');
  const file = join(dir, 'settings.json');
  let settings = {};
  try {
    settings = JSON.parse(readFileSync(file, 'utf8')).settings ?? {};
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      settings: {
        ...settings,
        ...(theme ? { theme } : {}),
        shortcuts: { nextSession: 'Alt+Shift+ArrowRight', previousSession: 'Alt+Shift+ArrowLeft' },
      },
    }),
  );
  return dir;
}

export function linkedAgentsEnv(legacy = false) {
  return {
    CONDUIT_E2E: '1',
    CONDUIT_SSH_PATH: process.execPath,
    CONDUIT_E2E_SSH_ARGS_PREFIX: JSON.stringify([join(REPO, 'test/e2e/fixtures/fake-ssh.cjs')]),
    FAKE_SSH_LINK_MINOR_11: legacy ? '1' : '',
  };
}

async function seedSessions(peer) {
  const ids = [];
  for (const name of TITLES) {
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name,
    });
    const result = await peer.c2.call('sessions.start', { sessionId });
    assert(result.ok, `could not start ${name} on peer: ${JSON.stringify(result)}`);
    ids.push(sessionId);
  }
  return ids;
}

export async function visibleBox(page, locator, name) {
  await locator.waitFor({ state: 'visible', timeout: WAIT_MS });
  const [box, viewport] = await Promise.all([
    locator.boundingBox(),
    page.evaluate(() => ({ width: innerWidth, height: innerHeight })),
  ]);
  assert(
    box &&
      box.width > 0 &&
      box.height > 0 &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= viewport.width + 1 &&
      box.y + box.height <= viewport.height + 1,
    `off-screen ${name}: ${JSON.stringify(box)}`,
  );
}

export async function waitForLinkedAgent(page, machineId, sessionId, machineName, timeout) {
  const row = page
    .getByRole('tree', { name: 'Agents', exact: true })
    .locator(`[data-remote-id="remote:${machineId}:${sessionId}"]`);
  assert(
    await pollUntil(
      async () =>
        row.evaluateAll(
          (nodes, name) =>
            nodes.some((node) => node.getAttribute('aria-label')?.includes(`on ${name}`)),
          machineName,
        ),
      timeout,
      100,
    ),
    `no linked agent for ${machineName} within ${timeout} ms`,
  );
  return row;
}

export async function runLinkedAgents(
  { page, userDataDir, cleanup },
  { legacy = false, capture = async () => {}, prepare = async () => {} } = {},
) {
  let app;
  let peer;
  try {
    await prepare();
    app = await appServerClient(userDataDir);
    peer = await startServer('linked-agents');
    const ids = await seedSessions(peer);
    phase(
      legacy ? 'minor 11 still lists every linked agent' : 'existing agents appear after linking',
    );
    const { bId, bName } = await addSshMachine(app, peer, WAIT_MS);
    const key = (id) => `remote:${bId}:${id}`;
    const tree = page.getByRole('tree', { name: 'Agents', exact: true });
    const rows = tree.locator('[data-remote-id]');
    const row = (id) => tree.locator(`[data-remote-id="${key(id)}"]`);
    const first = row(ids[0]);
    assert(
      await pollUntil(async () => (await rows.count()) === 3, 2_000, 50),
      'not all three agents appeared within two seconds of Online',
    );
    for (const id of ids) await visibleBox(page, row(id), id);

    if (legacy) {
      const state = await networkState({ c2: app });
      const snapshot = state.links.find((link) => link.machineId === bId)?.snapshot;
      assert(snapshot?.sessions.length === 3, 'legacy snapshot was not delivered');
      for (const session of snapshot.sessions)
        for (const field of ['createdAt', 'lastActiveAt', 'statusText', 'icon', 'space'])
          assert(!Object.hasOwn(session, field), `legacy snapshot leaked ${field}`);
      assert(
        !readAudit(peer.userData).some((entry) => entry.kind.endsWith('.refused')),
        'minor-11 peer audited a refusal',
      );
      assert(!(await first.locator('.session__age').count()), 'legacy row shows an age');
      return;
    }

    await capture('links-agents-only-remote');
    phase('one click attaches a live linked terminal');
    await page.evaluate(() => {
      window.__terms = {};
    });
    await first.locator('[data-agent-action="select"]').click();
    const pane = page.locator(`.remote-pane[data-remote-key="${key(ids[0])}"]`);
    await visibleBox(page, pane.locator('.xterm'), 'linked terminal');
    await pane.locator('.xterm').click();
    await page.keyboard.press('k');
    assert(
      await pollUntil(
        async () =>
          (await logicalLines(page, key(ids[0])))?.some((line) => line.includes('ECHO:k')),
        WAIT_MS,
        100,
      ),
      'the linked terminal did not echo typed input',
    );

    phase('link icon gives the machine name on hover and focus');
    await first.locator('.remote-machine-icon').hover();
    const tooltip = page
      .getByRole('tooltip', { includeHidden: true })
      .filter({ hasText: `On ${bName}` });
    await visibleBox(page, tooltip, 'machine tooltip on hover');
    await capture('links-agents-remote');
    await page.mouse.move(0, 0);
    await first.press('ArrowUp');
    await page.keyboard.press('ArrowDown');
    await visibleBox(page, tooltip, 'machine tooltip on focus');
    await page.keyboard.press('Escape');

    await tapMcp(page);
    const localWork = join(userDataDir, 'local-work');
    mkdirSync(localWork, { recursive: true });
    const local = await openFake(page, localWork);
    const localRow = tree.locator(`[data-sessionid="${local.sessionId}"]`);
    await localRow.waitFor({ state: 'visible' });
    phase('group and filter by machine with mouse and keyboard');
    const trigger = page.getByRole('button', { name: /^Agents view options/ });
    const menu = page.getByRole('menu', { name: 'Agents view options', exact: true });
    await trigger.click();
    await visibleBox(page, menu.getByRole('menuitemradio', { name: 'By machine' }), 'By machine');
    await capture('links-agents-view-menu');
    const byMachine = menu.getByRole('menuitemradio', { name: 'By machine' });
    await byMachine.click();
    assert(
      (await byMachine.getAttribute('aria-checked')) === 'true',
      'pointer did not group by machine',
    );
    await menu.getByRole('menuitemradio', { name: 'By status' }).press('Enter');
    await byMachine.press('Enter');
    assert(
      (await byMachine.getAttribute('aria-checked')) === 'true',
      'keyboard did not group by machine',
    );
    await menu.getByRole('menuitemcheckbox', { name: bName, exact: true }).click();
    await localRow.waitFor({ state: 'detached' });
    const machineChip = menu.getByRole('menuitemcheckbox', { name: bName, exact: true });
    await machineChip.press('Space');
    await localRow.waitFor({ state: 'visible' });
    await machineChip.press('Escape');
    await visibleBox(
      page,
      tree.getByRole('treeitem', { name: /^This computer \(/ }),
      'local machine header',
    );
    await capture('links-agents-by-machine');

    phase('linked row menu has Open and Close');
    await first.press('Shift+F10');
    const rowMenu = page
      .getByRole('menu')
      .filter({ has: page.getByRole('menuitem', { name: 'Open', exact: true }) });
    await visibleBox(
      page,
      rowMenu.getByRole('menuitem', { name: 'Close', exact: true }),
      'linked row close',
    );
    await capture('links-agents-row-menu');
    await page.keyboard.press('Escape');

    phase('clear filters restores the linked rows');
    await page.getByRole('button', { name: 'Search agents' }).click();
    const search = page.locator('.sessbar__filter');
    await search.fill('no agent matches this phrase');
    await visibleBox(
      page,
      page.getByRole('button', { name: 'Clear filters', exact: true }),
      'clear filters',
    );
    await capture('links-agents-no-match');
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await first.waitFor({ state: 'visible' });

    phase('search palette and next/previous reach linked sessions');
    await page.keyboard.press('Control+p');
    await page.locator('.palette input').fill(TITLES[0]);
    await page.keyboard.press('Enter');
    await pane.waitFor({ state: 'visible' });
    await localRow.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Go to', exact: true }).click();
    await pane.waitFor({ state: 'detached' });
    await first.locator('[data-agent-action="select"]').click();
    await pane.waitFor({ state: 'visible' });
    await page.keyboard.press('Alt+Shift+ArrowRight');
    await pane.waitFor({ state: 'detached' });
    await page.keyboard.press('Alt+Shift+ArrowLeft');
    await pane.waitFor({ state: 'visible' });

    const hasEcho = async (echo) =>
      (await logicalLines(page, key(ids[0])))?.some((line) => line.includes(`ECHO:${echo}`));
    assert(
      await pollUntil(() => hasEcho('k'), WAIT_MS, 100),
      'terminal did not restore its earlier echo',
    );
    phase('restart preserves the selected row and its last terminal screen');
    await peer.restart(async () => {
      const offline = row(ids[0]);
      assert(
        await pollUntil(
          async () => (await offline.getAttribute('aria-label'))?.includes('Offline'),
          WAIT_MS,
          100,
        ),
        'the selected agent was not marked Offline during restart',
      );
      assert(
        (await offline.getAttribute('aria-selected')) === 'true',
        'offline row lost selection',
      );
      await visibleBox(page, offline, 'offline linked agent');
      await capture('links-agents-offline');
      await visibleBox(
        page,
        pane.getByRole('button', { name: 'Reconnect', exact: true }),
        'reconnect',
      );
      assert(await hasEcho('k'), 'offline pane erased the visible terminal');
      await capture('links-remote-pane-offline');
    });
    assert(
      await pollUntil(
        async () => !(await first.getAttribute('aria-label'))?.includes('Offline'),
        WAIT_MS,
        100,
      ),
      'the selected agent did not return online',
    );
    assert((await first.getAttribute('aria-selected')) === 'true', 'reconnect lost selection');

    await pane.locator('.xterm').click();
    await page.keyboard.press('r');
    assert(await pollUntil(() => hasEcho('r'), WAIT_MS, 100), 'peer did not echo after reconnect');
    phase('an ended session keeps its screen');
    await peer.c2.call('sessions.remove', { sessionId: ids[0] });
    await visibleBox(page, pane.getByText('Session ended', { exact: true }), 'ended terminal');
    assert(await hasEcho('r'), 'ended pane erased the visible terminal');
    await capture('links-remote-pane-ended');

    phase('removing the last machine ignores saved machine grouping and filters');
    await trigger.click();
    await menu.getByRole('menuitemcheckbox', { name: bName, exact: true }).click();
    await page.keyboard.press('Escape');
    await app.call('machines.remove', { machineId: bId });
    await localRow.waitFor({ state: 'visible' });
    await trigger.click();
    assert(
      (await menu.getByRole('menuitemradio', { name: 'By machine' }).count()) === 0,
      'By machine remains after the last link was removed',
    );
    assert(
      (await menu.getByRole('menuitemcheckbox', { name: bName, exact: true }).count()) === 0,
      'machine chip remains after the last link was removed',
    );
  } catch (error) {
    await captureFailure();
    throw error;
  } finally {
    app?.close();
    // The window and its agents must release any peer fixture handles before the peer removes them.
    await cleanup();
    await peer?.stop();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let exitCode = 0;
  try {
    for (const legacy of [false, true]) {
      const fixture = await launchApp({
        userDataDir: linkedAgentsProfile(),
        env: linkedAgentsEnv(legacy),
        openFolder: false,
      });
      await runLinkedAgents(fixture, { legacy });
    }
    console.log('[net-remote-agents] PASS');
  } catch (error) {
    console.error('[net-remote-agents] FAIL', error);
    exitCode = 1;
  }
  await finishScenario(exitCode);
}
