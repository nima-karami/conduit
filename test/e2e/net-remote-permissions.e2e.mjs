import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tapMcp, until } from './conduit-mcp-helpers.mjs';
import { assert, cleanupProfiles, finishScenario, launchApp, phase, REPO } from './harness.mjs';
import { linkView, networkState, readAudit, startServerPair } from './net-helpers.mjs';
import { settingsLinkFixtureArgs } from './net-remote-settings.e2e.mjs';
import { linkRequestPair } from './net-requests.e2e.mjs';

export const REMOTE_PERMISSIONS_SCENES = [
  'settings-mcp-two-questions',
  'settings-mcp-roles-machine',
  'settings-links-plain',
  'links-machine-permissions',
  'links-add-full-control',
];

const settings = (page) => page.getByRole('region', { name: 'Settings', exact: true });
const openSettings = (page) => page.locator('.footbtn[title^="Settings"]').click();
const openLinks = (page) =>
  settings(page).getByRole('button', { name: 'Links', exact: true }).click();
const connection = (page, name) =>
  settings(page)
    .locator('.settings-links')
    .getByRole('button', {
      name: `${name}, connected`,
      exact: true,
    });
const mcpState = async (server) => (await server.c2.call('events.subscribe')).mcp;

async function eventually(label, predicate) {
  assert(await until(predicate, 30_000), `timed out waiting for ${label}`);
}

async function assertInViewport(locator, label) {
  await locator.waitFor();
  // A positive bounding box alone misses clipping by a zero-height scroll container.
  const intersection = await locator.evaluate(
    (element) =>
      new Promise((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();
          resolve({
            width: entry.intersectionRect.width,
            height: entry.intersectionRect.height,
            panelHeight: element.closest('[role="tabpanel"]')?.clientHeight,
          });
        });
        observer.observe(element);
      }),
  );
  assert(
    intersection.width > 0 && intersection.height > 0,
    `${label} is clipped in the machine settings viewport: ${JSON.stringify(intersection)}`,
  );
}

async function openAddMachine(page) {
  await settings(page).getByRole('button', { name: 'Back to Conduit' }).click();
  await page.getByRole('button', { name: 'Add link' }).click();
  await page
    .getByRole('dialog', { name: 'New link' })
    .getByRole('button', { name: /^Add a machine over SSH/ })
    .click();
  return page.getByRole('dialog', { name: 'Add a machine' });
}

async function saveRule(page, select, profile, keyboard = false) {
  if (keyboard) {
    await select.focus();
    await select.press('ArrowDown');
  } else {
    await select.selectOption(profile);
  }
  const selected = await select.inputValue();
  assert(selected === profile, `Staged role: expected ${profile}, selected ${selected}`);
  const review = settings(page).getByRole('button', { name: 'Review changes', exact: true });
  const confirm = settings(page).getByRole('button', { name: 'Confirm and save', exact: true });
  const roleName = await select.evaluate((element) =>
    element.selectedOptions[0].textContent.trim(),
  );
  if (keyboard) await review.press('Enter');
  else await review.click();
  const reviewedRole = settings(page)
    .getByRole('heading', { name: 'After', exact: true })
    .locator('xpath=following-sibling::p[1]');
  await reviewedRole.waitFor();
  assert(
    (await reviewedRole.textContent()).startsWith(`Role: ${roleName} ·`),
    `Review for ${profile} shows ${await reviewedRole.textContent()}`,
  );
  if (keyboard) {
    await eventually('Confirm and save becomes enabled', () => confirm.isEnabled());
    const isFocused = (element) => document.activeElement === element;
    const heading = settings(page).getByRole('heading', { name: /^Review assignment/ });
    assert(await heading.evaluate(isFocused), 'Opening Review did not focus its heading');
    await page.keyboard.press('Tab');
    assert(
      await settings(page).getByRole('button', { name: 'Back', exact: true }).evaluate(isFocused),
      'Tab from the review heading did not focus Back',
    );
    await page.keyboard.press('Tab');
    assert(await confirm.evaluate(isFocused), 'Tab from Back did not focus Confirm and save');
    await page.keyboard.press('Enter');
  } else {
    await confirm.click();
  }
}

export async function runRemotePermissions({
  theme,
  prepare = async () => {},
  capture = async () => {},
  scenes = [],
} = {}) {
  const show = (name, launched) => (scenes.includes(name) ? capture(name, launched) : undefined);
  let pair;
  let own;
  let peer;
  const fixture = mkdtempSync(join(tmpdir(), 'net-remote-permissions-'));
  const control = join(fixture, 'mode');
  const observed = join(fixture, 'frames');
  const policyFrames = () =>
    readFileSync(observed, 'utf8')
      .trimEnd()
      .split('\n')
      .filter((line) => line.startsWith('policy '))
      .map((line) => JSON.parse(line.slice('policy '.length)));
  writeFileSync(control, 'record-policy');
  writeFileSync(observed, '');
  try {
    pair = await startServerPair({
      electronProfile: true,
      serverEnv: {
        CONDUIT_SSH_PATH: process.execPath,
        CONDUIT_E2E_SSH_ARGS_PREFIX: settingsLinkFixtureArgs(control, observed),
      },
    });
    const { a, b } = pair;
    const { aId, bId } = await linkRequestPair(a, b);
    const aName = (await networkState(b)).links.find(({ machineId }) => machineId === aId)?.name;
    const bName = (await networkState(a)).machines.find(
      ({ machine_id }) => machine_id === bId,
    )?.machine;
    assert(aName && bName, 'both ends should know their peer name');

    phase('1. A current server migrates an own link with stored messaging and monitoring off');
    const filename = join(b.userData, 'network', 'links.json');
    const readLinks = () => JSON.parse(readFileSync(filename, 'utf8'));
    await b.restart(() => {
      const saved = readLinks();
      const record = saved.links.find(({ machineId }) => machineId === aId);
      assert(record?.trust === 'own', 'missing own link in the migration fixture');
      record.capabilities = { ...record.capabilities, messaging: false, monitor: false };
      writeFileSync(filename, JSON.stringify(saved));
    });
    const migrated = readLinks().links.find(({ machineId }) => machineId === aId);
    assert(
      migrated?.capabilities.messaging && migrated.capabilities.monitor,
      'migration was not persisted',
    );
    await eventually('the link reconnects and advertises the migrated flags', async () => {
      const link = await linkView(a.c2, bId);
      return (
        link?.state === 'up' && link.peerCapabilities?.monitor && link.peerCapabilities?.messaging
      );
    });
    assert(
      readAudit(b.userData).filter(
        (row) =>
          row.kind === 'link.capability' && row.peer === aId && row.detail?.reason === 'always-on',
      ).length === 1,
      'own-link migration should record exactly one event',
    );

    await b.c2.call('ui.presence', {
      windows: [
        { windowId: 1, focused: true, ready: true, visibleSessionIds: [], ownedSessionIds: [] },
      ],
    });
    const policy = (await mcpState(b)).policy;
    const worker = policy.profiles.find(({ id }) => id === 'worker');
    assert(worker, 'B is missing the Worker role');
    const denyRole = {
      ...worker,
      id: 'p-deny-all',
      name: 'Deny all',
      builtIn: false,
      rules: Object.fromEntries(
        Object.entries(worker.rules).map(([tool, rule]) => [tool, { ...rule, decision: 'deny' }]),
      ),
    };
    const fixtureRole = await b.c2.call('mcp.fromRenderer', {
      windowId: 1,
      message: {
        type: 'mcp:saveProfile',
        requestId: 31,
        profile: denyRole,
        expectedToken: policy.editToken,
      },
    });
    assert(fixtureRole.reply?.result?.ok, 'failed to create B’s deny-all fixture role');

    const lastSeenVersion = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version;
    for (const { userData } of [a, b]) {
      writeFileSync(
        join(userData, 'settings.json'),
        JSON.stringify({ version: 1, settings: { theme, lastSeenVersion } }),
      );
    }
    own = await launchApp({ userDataDir: a.userData, openFolder: false });
    peer = await launchApp({ userDataDir: b.userData, openFolder: false });
    await prepare(own);
    const page = own.page;
    await tapMcp(page);

    phase('2. Links and the machine page lead to the selected machine’s MCP settings');
    await openSettings(page);
    await openLinks(page);
    assert(
      !(await settings(page)
        .locator('.settings-links [role="switch"], .settings-links select')
        .count()),
      'Links contains a permission control',
    );
    await show('settings-links-plain', own);
    await connection(page, bName).click();
    const permission = page
      .locator('.link-page')
      .getByRole('button', { name: 'Permissions', exact: true });
    await permission.waitFor();
    assert(
      !(await page
        .locator('.link-page')
        .getByRole('switch', { name: /message|watch|type into/i })
        .count()),
      'machine page contains a permission switch',
    );
    await show('links-machine-permissions', own);
    await permission.click();
    await settings(page)
      .getByRole('heading', { name: `MCP on ${bName}`, exact: true })
      .waitFor();
    const first = settings(page).getByRole('heading', {
      name: `What agents on ${bName} may do there`,
    });
    const second = settings(page).getByRole('heading', {
      name: `What agents from This computer may do on ${bName}`,
    });
    await assertInViewport(first, 'The remote agents group');
    await assertInViewport(second, 'The controller group');
    await assertInViewport(
      settings(page).getByRole('combobox', { name: 'Role for This computer', exact: true }),
      'The controller role selector',
    );
    assert(
      (await settings(page).getByRole('heading', { name: 'MCP', exact: true }).count()) === 0,
      'The remote MCP page repeats its title',
    );
    await show('settings-mcp-two-questions', own);
    await settings(page).getByRole('tab', { name: 'Roles', exact: true }).click();
    await assertInViewport(
      settings(page).locator('.permissions-role-list__table'),
      'The remote roles table',
    );
    await settings(page).getByRole('button', { name: 'New role', exact: true }).waitFor();
    if (scenes.includes('settings-mcp-roles-machine')) {
      await settings(page)
        .locator('.permissions-role-list__name')
        .filter({ hasText: /^Worker$/ })
        .click();
      await settings(page)
        .getByRole('complementary')
        .getByRole('heading', { name: 'Worker', exact: false })
        .waitFor();
      await show('settings-mcp-roles-machine', own);
    }
    if (scenes.length) {
      if (scenes.includes('links-add-full-control')) {
        const add = await openAddMachine(page);
        await add.getByRole('textbox').fill('studio.example');
        await add
          .getByText(
            'This shares your spaces and gives this computer full control of studio.example.',
          )
          .waitFor();
        await show('links-add-full-control', own);
      }
      return;
    }
    await settings(page).getByRole('tab', { name: 'Agents', exact: true }).click();

    phase('3. Pointer and keyboard edits arrive on B with A recorded as the author');
    const defaultRole = settings(page).getByRole('combobox', {
      name: 'New agents start with',
      exact: true,
    });
    const defaultOnB = async () =>
      (await mcpState(b)).policy.assignments.find(({ point }) => point.kind === 'default')
        ?.assignment.profileId;
    const pushesFromA = () =>
      readAudit(b.userData).filter((row) => row.kind === 'policy.pushed' && row.peer === aId);
    const auditBefore = pushesFromA().length;
    const verifyDefault = async (profile, count) => {
      let observed;
      const received = await until(async () => {
        observed = await defaultOnB();
        return observed === profile;
      }, 30_000);
      assert(
        received,
        `Expected B’s default ${profile}, got ${observed}. A’s applied audit revisions on B: ${JSON.stringify(pushesFromA().map(({ detail }) => detail?.rev))}`,
      );
      await eventually(`A records ${profile} as applied`, async () => {
        const mirror = (await mcpState(a)).policy.machines.find(
          ({ machineId }) => machineId === bId,
        );
        return (
          mirror?.status === 'applied' &&
          mirror.policy.assignments.some(
            ({ point, assignment }) => point.kind === 'default' && assignment.profileId === profile,
          )
        );
      });
      await eventually(`A's renderer shows ${profile} as applied`, () =>
        page.evaluate(
          ({ machineId, profileId }) => {
            const mirror = window.__mcp?.policy.machines.find((row) => row.machineId === machineId);
            return (
              mirror?.status === 'applied' &&
              mirror.policy.assignments.some(
                ({ point, assignment }) =>
                  point.kind === 'default' && assignment.profileId === profileId,
              )
            );
          },
          { machineId: bId, profileId: profile },
        ),
      );
      assert(
        pushesFromA().length === auditBefore + count,
        `Expected ${count} applied edits of B’s default by A, got ${pushesFromA().length - auditBefore}`,
      );
    };
    await saveRule(page, defaultRole, 'observer');
    await verifyDefault('observer', 1);
    await eventually(
      'A’s role control shows Observer and is ready for the next edit',
      async () =>
        (await defaultRole.inputValue()) === 'observer' && (await defaultRole.isEnabled()),
    );
    await saveRule(page, defaultRole, 'worker', true);
    await eventually('B receives the Worker default assignment', () =>
      policyFrames().some(
        (frame) =>
          frame.t === 'policy.push' &&
          frame.assignments.some(
            ({ point, profileId }) => point.kind === 'default' && profileId === 'worker',
          ),
      ),
    );
    await verifyDefault('worker', 2);

    phase('4. A can restore both rules and the master switch after denying its agents access');
    const peerRole = settings(page).getByRole('combobox', {
      name: 'Role for This computer',
      exact: true,
    });
    const controllerRole = async () =>
      (await mcpState(b)).policy.assignments.find(
        ({ point }) => point.kind === 'peer' && point.machineId === aId,
      )?.assignment.profileId;
    await saveRule(page, peerRole, 'p-deny-all');
    await eventually(
      'B denies all agent actions from A',
      async () => (await controllerRole()) === 'p-deny-all',
    );

    const master = settings(page).getByRole('switch', {
      name: 'Let agents message each other and you',
    });
    await settings(page).getByRole('tab', { name: 'Settings', exact: true }).click();
    await master.click();
    await page
      .getByRole('alertdialog', { name: 'Turn off Conduit MCP?' })
      .getByRole('button', { name: 'Turn off', exact: true })
      .click();
    const masterOn = async () => (await b.c2.call('events.subscribe')).settings.conduitMcp;
    await eventually('B’s master switch is off', async () => !(await masterOn()));
    await settings(page).getByRole('tab', { name: 'Agents', exact: true }).click();
    await saveRule(page, peerRole, 'lead');
    await eventually(
      'B restores its controller role while the master is off',
      async () => (await controllerRole()) === 'lead',
    );
    assert(!(await masterOn()), 'restoring the role changed B’s master switch');
    await settings(page).getByRole('tab', { name: 'Settings', exact: true }).click();
    await master.click();
    await eventually('A restores B’s master switch', masterOn);

    await openSettings(peer.page);
    await openLinks(peer.page);
    await connection(peer.page, aName).click();
    await peer.page
      .locator('.link-page')
      .getByRole('button', { name: 'Permissions', exact: true })
      .click();
    await settings(peer.page)
      .getByRole('heading', { name: `What agents from ${aName} may do on this computer` })
      .waitFor();
    await settings(peer.page).getByRole('heading', { name: aName, exact: true }).waitFor();
    assert(
      !(await settings(peer.page).getByRole('combobox', { name: 'Settings machine' }).count()),
      'inbound-only controller appeared in the machine picker',
    );

    const add = await openAddMachine(page);
    await add
      .getByText(
        'This shares your spaces and gives this computer full control of the machine you add.',
      )
      .waitFor();
  } catch (error) {
    console.error(
      '[net-remote-permissions] controller policy wire:',
      JSON.stringify(policyFrames()),
    );
    throw error;
  } finally {
    try {
      await cleanupProfiles({ app: own, server: pair?.a }, { app: peer, server: pair?.b });
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runRemotePermissions();
    await finishScenario(0);
  } catch (error) {
    console.error(error);
    await finishScenario(error?.name === 'AssertionError' ? 1 : 2);
  }
}
