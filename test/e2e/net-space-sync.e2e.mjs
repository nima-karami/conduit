import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assert,
  captureFailure,
  cleanupProfiles,
  evaluateMain,
  finishScenario,
  launchApp,
  phase,
  pollUntil,
  profileDir,
} from './harness.mjs';
import { addSshMachine, appServerClient } from './net-app-helpers.mjs';
import { ECHO_AGENT, networkState, readAudit, startServer } from './net-helpers.mjs';
import { linkedAgentsEnv } from './net-remote-agents.e2e.mjs';

const WAIT = 15_000;
export const SPACE_SCENES = [
  'links-space-remote',
  'links-space-mixed',
  'links-space-delete',
  'links-space-held',
];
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

function seedSpaceRule(userDataDir, projectId) {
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
}

export async function runSpaceSync({ theme, prepare, capture } = {}) {
  const env = linkedAgentsEnv();
  const userDataDir = profileDir('net-space-sync-a');
  const projectId = 'os-consent';
  writeFileSync(
    join(userDataDir, 'settings.json'),
    JSON.stringify({ version: 1, settings: { askOsOpen: false, ...(theme ? { theme } : {}) } }),
  );
  writeFileSync(
    join(userDataDir, 'os-open.json'),
    JSON.stringify({ mode: 'new', agentId: 'shell:sh', projectId, window: 'this' }),
  );
  writeFileSync(
    join(userDataDir, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: [
        { id: projectId, name: 'OS consent', order: 0 },
        ...(capture
          ? [
              {
                id: 'held-scene',
                name: 'Kept work',
                order: 1,
                sharedIds: ['held-scene-id'],
                stamp: { n: 1, by: 'previous-machine' },
                fresh: false,
                held: { by: 'previous-machine' },
              },
            ]
          : []),
      ],
    }),
  );
  seedSpaceRule(userDataDir, projectId);
  let launched;
  let a;
  let b;
  let c;
  try {
    b = await startServer('space-b', { serverEnv: env });
    c = await startServer('space-c', { serverEnv: env });
    launched = await launchApp({ userDataDir, env, openFolder: false });
    const { page } = launched;
    await prepare?.(launched);
    a = { label: 'A', userData: userDataDir, c2: await appServerClient(userDataDir) };
    // Terminal events are scoped to the subscribed connection that owns the remote view.
    await a.c2.call('events.subscribe');
    phase('a saved OS open choice still asks about access before starting');
    const file = join(userDataDir, 'open-from-os.txt');
    writeFileSync(file, 'OS placement prompt');
    await evaluateMain(
      launched.app,
      ({ app }, target) => {
        app.emit('second-instance', null, [app.getPath('exe'), target]);
      },
      file,
    );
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
    const { aId, bId, bName } = await addSshMachine(a.c2, b, WAIT);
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

    phase('an incoming rename preserves the local draft');
    const renamed = spaceRow(page, 'Shared renamed');
    await renamed.click({ button: 'right' });
    await page.locator('.ctxmenu__item', { hasText: 'Rename…' }).click();
    const draft = page.getByRole('textbox', { name: 'Rename Shared renamed' });
    await draft.fill('My draft');
    await b.c2.call('projects.rename', { id: bSpace, name: 'Incoming name' });
    const incoming = page.getByRole('textbox', { name: 'Rename Incoming name' });
    await incoming.waitFor({ state: 'visible' });
    assert((await incoming.inputValue()) === 'My draft', 'incoming rename replaced the draft');
    await incoming.press('Enter');
    await waitForSpace(b, 'My draft', 1, 2000);

    phase('a remote agent appears in its shared space');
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
    const remoteTip = `Agents on ${bName}`;
    const remoteRow = spaceRow(page, `My draft, ${remoteTip}`);
    await remoteRow.waitFor({ state: 'visible' });
    const icon = remoteRow.locator('.space__notice svg');
    const box = await icon.boundingBox();
    assert(box?.width === 12 && box.height === 12, 'expected a 12px link icon');
    const tooltip = page.locator('[role="tooltip"]').filter({ hasText: remoteTip });
    await remoteRow.hover({ position: { x: 12, y: 10 } });
    await tooltip.waitFor({ state: 'visible' });
    const tipBox = await tooltip.boundingBox();
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    assert(
      tipBox &&
        tipBox.x >= 0 &&
        tipBox.y >= 0 &&
        tipBox.x + tipBox.width <= viewport.width &&
        tipBox.y + tipBox.height <= viewport.height,
      'the remote space tooltip must fit in the viewport',
    );
    await spaceRow(page, 'All').click();
    await tooltip.waitFor({ state: 'hidden' });
    await page.keyboard.press('Tab');
    if (capture) await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await remoteRow.and(page.locator(':focus-visible')).waitFor({ state: 'visible' });
    await tooltip.waitFor({ state: 'visible' });
    await capture?.('links-space-remote', launched);
    await page.keyboard.press('Escape');

    const [localSpace] = nameOf(a, 'My draft');
    const { sessionId: localId } = await a.c2.call('sessions.create', {
      agentId: process.platform === 'win32' ? 'shell:cmd' : 'shell:sh',
      home: userDataDir,
      projectId: localSpace.id,
    });
    const mixed = spaceRow(page, 'My draft');
    await mixed.getByText('2 agents', { exact: true }).waitFor({ state: 'visible' });
    assert((await mixed.locator('.space__notice').count()) === 0, 'mixed spaces have no link icon');
    await capture?.('links-space-mixed', launched);
    await mixed.click({ button: 'right' });
    await page.locator('.ctxmenu__item', { hasText: 'Delete space…' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Delete “My draft”?' });
    await dialog
      .getByText(
        `Its 2 agents on this computer and ${bName} keep running. They move to No space unless a rule on a linked machine keeps them in the space.`,
        { exact: true },
      )
      .waitFor({ state: 'visible' });
    await capture?.('links-space-delete', launched);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    if (capture) {
      const held = spaceRow(
        page,
        'Kept work, Deleted on another machine. Kept here because a rule needs it.',
      );
      await spaceRow(page, 'All').click();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await held.and(page.locator(':focus-visible')).waitFor({ state: 'visible' });
      await page
        .locator('[role="tooltip"]')
        .filter({ hasText: 'Kept here because a rule needs it.' })
        .waitFor({ state: 'visible' });
      await capture('links-space-held', launched);
      return;
    }
    await a.c2.call('sessions.remove', { sessionId: localId });
    await remoteRow.click();
    await remoteRow.and(page.locator('[aria-pressed=true]')).waitFor();

    phase('an offline delete ungroups B’s live agent and returns the selection to All');
    await b.restart(async () => {
      const [space] = nameOf(a, 'My draft');
      await a.c2.call('projects.delete', { id: space.id });
    });
    await waitForSpace(b, 'My draft', 0);
    await spaceRow(page, 'All').and(page.locator('[aria-pressed=true]')).waitFor();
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
      seedSpaceRule(b.userData, 'offline-rebuilt');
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

    phase('a remote start into a shared space requires exact placement consent');
    assert(
      await pollUntil(
        async () =>
          (await networkState(b)).links.some(
            (link) =>
              link.machineId === aId &&
              link.transport === 'ssh' &&
              link.state === 'up' &&
              link.capabilities.drive,
          ),
        WAIT,
        40,
      ),
      'B did not grant drive to its authenticated SSH controller',
    );
    const shared = nameOf(a, 'Three machines')[0]?.sharedIds?.[0];
    assert(shared, 'the destination space has a shared id');
    const remoteStart = (rules) =>
      a.c2.call('remote.agent', {
        machineId: bId,
        requestId: 'shared-space-start',
        op: {
          op: 'start',
          agentId: ECHO_AGENT,
          folder: b.work,
          roots: [],
          name: 'Confirmed remote start',
          space: shared,
          brief: { kind: 'none' },
          confirm: { guests: [], rules },
        },
      });
    const countSessions = async () =>
      (await b.c2.call('events.subscribe')).sessions.filter(
        (session) => session.name === 'Confirmed remote start',
      );
    const refused = await remoteStart([]);
    assert(
      refused.error === 'needs_confirmation',
      `expected placement refusal, got ${JSON.stringify(refused)}`,
    );
    assert(refused.confirm?.rules.length === 1, 'expected exactly one placement rule');
    assert((await countSessions()).length === 0, 'a refused start created an agent');
    const stale = await remoteStart(['expired-rule']);
    assert(stale.error === 'needs_confirmation', 'stale consent should still require confirmation');
    assert((await countSessions()).length === 0, 'stale consent created an agent');
    const rules = refused.confirm.rules.map(({ key }) => key);
    const started = await remoteStart(rules);
    assert(
      started.ok && started.result.op === 'start',
      `remote start failed: ${JSON.stringify(started)}`,
    );
    const replay = await remoteStart(rules);
    assert(
      replay.ok && replay.result.sessionId === started.result.sessionId,
      'retry changed the session id',
    );
    const sessions = await countSessions();
    const [bSpaceAfter] = nameOf(b, 'Three machines');
    assert(
      sessions.length === 1 && sessions[0].projectId === bSpaceAfter.id,
      'expected exactly one session in B’s space',
    );
    assert(sessions[0].status === 'running', 'the confirmed agent is not running');
    const startedView = await a.c2.call('remote.attach', {
      machineId: bId,
      sessionId: started.result.sessionId,
    });
    const echoMessages = () =>
      a.c2.events
        .filter(({ type, data }) => type === 'remote.data' && data.viewId === startedView.viewId)
        .map(({ data }) => data.data)
        .join('');
    assert(
      await pollUntil(
        () => (startedView.firstPaint + echoMessages()).includes('E2E-READY'),
        WAIT,
        40,
      ),
      'the confirmed agent did not emit its ready marker',
    );
    await a.c2.call('remote.detach', { viewId: startedView.viewId });
  } catch (error) {
    if (launched) await captureFailure();
    throw error;
  } finally {
    a?.c2.close();
    await cleanupProfiles({ app: launched }, { server: b }, { server: c });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let exitCode = 0;
  try {
    await runSpaceSync();
    console.log('[net-space-sync] PASS');
  } catch (error) {
    console.error('[net-space-sync] FAIL', error);
    exitCode = 1;
  }
  await finishScenario(exitCode);
}
