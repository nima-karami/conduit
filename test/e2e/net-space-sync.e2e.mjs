import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  captureFailure,
  finishScenario,
  launchApp,
  phase,
  pollUntil,
  profileDir,
} from './harness.mjs';
import { addSshMachine, appServerClient } from './net-app-helpers.mjs';
import { ECHO_AGENT, readAudit, startServer } from './net-helpers.mjs';
import { linkedAgentsEnv } from './net-remote-agents.e2e.mjs';

const WAIT = 15_000;
const nameOf = (host, name) => {
  const file = join(host.userData, 'projects.json');
  return existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8')).projects.filter((space) => space.name === name)
    : [];
};
const spaceRow = (page, name) =>
  page.getByRole('button', { name, exact: true }).and(page.locator('[data-space-id]'));
const createSpace = (host, name) => host.c2.call('projects.create', { name });

async function waitForSpace(host, name, count = 1, timeout = WAIT) {
  assert(
    await pollUntil(() => nameOf(host, name).length === count, timeout, 40),
    `${host.label} did not have ${count} space(s) named ${name}`,
  );
}

async function run() {
  const env = linkedAgentsEnv();
  const userDataDir = profileDir('net-space-sync-a');
  const projectId = 'os-consent';
  writeFileSync(
    join(userDataDir, 'settings.json'),
    JSON.stringify({ version: 1, settings: { askOsOpen: false } }),
  );
  writeFileSync(
    join(userDataDir, 'os-open.json'),
    JSON.stringify({ mode: 'new', agentId: 'shell:sh', projectId, window: 'this' }),
  );
  writeFileSync(
    join(userDataDir, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: [{ id: projectId, name: 'OS consent', order: 0 }],
    }),
  );
  const policyDir = join(userDataDir, 'conduit-mcp');
  mkdirSync(policyDir, { recursive: true });
  writeFileSync(
    join(policyDir, 'policy.json'),
    JSON.stringify({
      version: 1,
      profiles: [],
      overrides: [],
      migratedFrom: null,
      notes: { onScreenOnlyOffered: [] },
      assignments: [
        {
          point: { kind: 'default' },
          assignment: {
            profileId: 'worker',
            onScreenOnly: false,
            exceptions: [
              {
                tool: 'close_session',
                scope: { kind: 'space', projectId },
                rule: { decision: 'allow' },
              },
            ],
          },
        },
      ],
    }),
  );
  let launched;
  let a;
  let b;
  let c;
  try {
    b = await startServer('space-b', { serverEnv: env });
    c = await startServer('space-c', { serverEnv: env });
    launched = await launchApp({ userDataDir, env, openFolder: false });
    const { page } = launched;
    a = { label: 'A', userData: userDataDir, c2: await appServerClient(userDataDir) };
    // Terminal events are scoped to the subscribed connection that owns the remote view.
    await a.c2.call('events.subscribe');
    phase('a saved OS open choice still asks about access before starting');
    const file = join(userDataDir, 'open-from-os.txt');
    writeFileSync(file, 'OS placement prompt');
    await launched.app.evaluate(({ app }, target) => {
      app.emit('second-instance', null, [app.getPath('exe'), target]);
    }, file);
    const osPicker = page.getByRole('dialog', { name: 'Open in Conduit' });
    const placement = page.getByRole('alertdialog', { name: 'Start in “OS consent”?' });
    await placement.getByText(/allowing close session/).waitFor({ state: 'visible' });
    assert(await osPicker.isVisible(), 'OS consent should leave the picker open');
    await placement.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.textContent === 'Start session');
    await osPicker.getByRole('button', { name: 'Cancel', exact: true }).click();

    phase('first link: one Conduit on both machines, with keyboard renames');
    await createSpace(a, 'Conduit');
    const { id: bSpace } = await createSpace(b, 'Conduit');
    const { bId } = await addSshMachine(a.c2, b, WAIT);
    await Promise.all([waitForSpace(a, 'Conduit'), waitForSpace(b, 'Conduit')]);
    assert(
      await pollUntil(() => nameOf(b, 'Conduit')[0]?.sharedIds?.length === 2, WAIT, 40),
      'the initial IDs did not match',
    );
    const row = spaceRow(page, 'Conduit');
    await row.click({ button: 'right' });
    await page.locator('.ctxmenu__item', { hasText: 'Rename…' }).click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('Shared renamed');
    await page.keyboard.press('Enter');
    await waitForSpace(b, 'Shared renamed', 1, 2000);
    await spaceRow(page, 'Shared renamed').waitFor({ state: 'visible' });

    phase('an offline delete ungroups B’s live agent');
    const { sessionId } = await b.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: b.work,
      projectId: bSpace,
    });
    b.c2.notify('term.resize', { sessionId, cols: 100, rows: 30 });
    assert(
      (await b.c2.call('sessions.start', { sessionId })).ok,
      'B could not start the echo agent',
    );
    await b.restart(async () => {
      const [space] = nameOf(a, 'Shared renamed');
      await a.c2.call('projects.delete', { id: space.id });
    });
    await waitForSpace(b, 'Shared renamed', 0);
    let echoView;
    assert(
      await pollUntil(
        async () => {
          try {
            echoView = await a.c2.call('remote.attach', { machineId: bId, sessionId });
            if (echoView.firstPaint.includes('E2E-READY')) return true;
            await a.c2.call('remote.detach', { viewId: echoView.viewId });
            return false;
          } catch {
            return false;
          }
        },
        WAIT,
        100,
      ),
      'B’s original echo agent did not survive the restart and delete',
    );
    const eventStart = a.c2.events.length;
    await a.c2.call('remote.input', { machineId: bId, sessionId, data: 'z\r' });
    const driveEvents = () =>
      readAudit(b.userData)
        .filter((event) => event.kind === 'drive.start' || event.kind === 'drive.refused')
        .slice(-10);
    assert(
      await pollUntil(
        () =>
          driveEvents().some(
            (event) => event.kind === 'drive.start' && event.detail?.sessionId === sessionId,
          ),
        WAIT,
        100,
      ),
      `B did not accept input for its original session: ${JSON.stringify(driveEvents())}`,
    );
    const output = () =>
      a.c2.events
        .slice(eventStart)
        .filter((event) => event.type === 'remote.data' && event.data.viewId === echoView.viewId)
        .map((event) => event.data.data);
    assert(
      await pollUntil(() => output().join('').includes('ECHO:z'), WAIT, 100),
      `B accepted input but the original view did not echo: ${JSON.stringify(output().slice(-10))}`,
    );
    await a.c2.call('remote.detach', { viewId: echoView.viewId });

    phase('same-name spaces created apart match when the machines reconnect');
    await b.restart(async () => {
      await createSpace(a, 'Conduit rebuilt');
      const file = join(b.userData, 'projects.json');
      const book = JSON.parse(readFileSync(file, 'utf8'));
      book.projects.push({
        id: 'offline-rebuilt',
        order: book.projects.length,
        name: 'Conduit rebuilt',
      });
      writeFileSync(file, JSON.stringify(book));
    });
    await Promise.all([waitForSpace(a, 'Conduit rebuilt'), waitForSpace(b, 'Conduit rebuilt')]);
    assert(
      await pollUntil(() => nameOf(b, 'Conduit rebuilt')[0]?.sharedIds?.length === 2, WAIT, 40),
      'the same-name offline spaces did not match by identity',
    );

    phase('B relays a rename to C on an SSH line');
    await addSshMachine(b.c2, c, WAIT);
    await waitForSpace(c, 'Conduit rebuilt');
    const [recreated] = nameOf(a, 'Conduit rebuilt');
    await a.c2.call('projects.rename', { id: recreated.id, name: 'Three machines' });
    await waitForSpace(c, 'Three machines');

    phase('unlinking keeps the spaces and linking again finds the same identity');
    await a.c2.call('machines.remove', { machineId: bId });
    await Promise.all([waitForSpace(a, 'Three machines'), waitForSpace(b, 'Three machines')]);
    await addSshMachine(a.c2, b, WAIT);
    await Promise.all([waitForSpace(a, 'Three machines'), waitForSpace(b, 'Three machines')]);
  } catch (error) {
    if (launched) await captureFailure();
    throw error;
  } finally {
    a?.c2.close();
    await launched?.cleanup();
    await Promise.all([b?.stop(), c?.stop()]);
  }
}

let exitCode = 0;
try {
  await run();
  console.log('[net-space-sync] PASS');
} catch (error) {
  console.error('[net-space-sync] FAIL', error);
  exitCode = 1;
}
await finishScenario(exitCode);
