import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_VERSION } from './auto-resume-helpers.mjs';
import { c2Auth } from './c2-auth.mjs';
import { C2 } from './c2-peer.mjs';
import { until } from './conduit-mcp-helpers.mjs';
import { assert, logicalLines, phase, pollUntil, REPO, runScenario } from './harness.mjs';
import { SERVER_PROTOCOL_GENERATION, teardownNames } from './harness-server-teardown.mjs';
import { ECHO_AGENT, linkView, networkState, startServer } from './net-helpers.mjs';

// A fresh profile with no local session links machine B over ssh and opens a session that B
// started itself (no lead on A). Open on B's machine page must show the live remote terminal, not
// the "Point an agent at a directory" empty state, and typing in it must reach B.

const WAIT_MS = 15_000;
const FAKE_SSH = join(REPO, 'test', 'e2e', 'fixtures', 'fake-ssh.cjs');
const ENV_KEYS = ['CONDUIT_SSH_PATH', 'CONDUIT_E2E_SSH_ARGS_PREFIX'];

/** The app's own server over C2, as in net-machines-ui.e2e.mjs. */
async function serverClient(userDataDir) {
  const { serverEndpoint } = teardownNames(userDataDir, process.platform, tmpdir());
  let c2 = null;
  const ok = await pollUntil(
    async () => {
      try {
        c2 = await C2.open(serverEndpoint);
        await c2.call('hello', {
          appVersion: APP_VERSION,
          generation: SERVER_PROTOCOL_GENERATION,
          auth: c2Auth(userDataDir),
        });
        return true;
      } catch {
        c2?.close();
        c2 = null;
        return false;
      }
    },
    30_000,
    250,
  );
  assert(ok && c2, 'the app server pipe never accepted a hello');
  return c2;
}

async function run(page, userDataDir, log) {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  let b;
  try {
    process.env.CONDUIT_SSH_PATH = process.execPath;
    process.env.CONDUIT_E2E_SSH_ARGS_PREFIX = JSON.stringify([FAKE_SSH]);
    const appC2 = await serverClient(userDataDir);
    try {
      b = await startServer('b');

      phase('1. B runs a session of its own; A has no local session');
      const { sessionId: remoteId } = await b.c2.call('sessions.create', {
        agentId: ECHO_AGENT,
        home: b.work,
      });
      b.c2.notify('term.resize', { sessionId: remoteId, cols: 100, rows: 30 });
      const started = await b.c2.call('sessions.start', { sessionId: remoteId });
      assert(started.ok, `echo start on B: ${JSON.stringify(started)}`);
      const aSnap = await appC2.call('events.subscribe', {});
      assert(
        (aSnap.sessions ?? []).length === 0,
        `A should start with no session: ${JSON.stringify(aSnap.sessions?.map((s) => s.id))}`,
      );

      phase('2. A adds B over ssh');
      const added = await appC2.call('link.sshAdd', {
        ssh: {
          target: 'fake',
          node: process.execPath,
          mainJs: join(REPO, 'out', 'server', 'main.js'),
          userData: b.userData,
        },
      });
      const bId = (await networkState(b)).machineId;
      assert(
        added?.ok === true && added.machineId === bId,
        `link.sshAdd: ${JSON.stringify(added)}`,
      );
      assert(
        await until(async () => (await linkView(appC2, bId))?.state === 'up', WAIT_MS),
        'A never reached B up over ssh',
      );
      const bName = (await networkState({ c2: appC2 })).machines.find(
        (m) => m.machine_id === bId,
      )?.machine;
      assert(typeof bName === 'string', `no machine name for ${bId}`);

      phase("3. Open on B's machine page shows the live remote terminal");
      await page.evaluate(() => {
        window.__terms = {};
      });
      const machineRow = page.getByRole('treeitem', { name: `${bName}, connected`, exact: true });
      await machineRow.click({ timeout: WAIT_MS });
      const machinePage = page.locator('.link-page');
      await machinePage.getByRole('heading', { name: bName }).waitFor({ timeout: WAIT_MS });
      const openSession = machinePage
        .getByRole('heading', { name: 'Sessions', exact: true })
        .locator('..')
        .getByRole('button', { name: 'Open', exact: true });
      await openSession.click({ timeout: WAIT_MS });
      const pane = page.locator('.remote-pane');
      await pane.locator('.xterm').waitFor({ state: 'visible', timeout: WAIT_MS });
      assert(
        (await page.getByText('Point an agent at a directory').count()) === 0,
        'the empty state is still shown over the remote pane',
      );
      const paneKey = `remote:${bId}:${remoteId}`;
      let lines = [];
      assert(
        await pollUntil(
          async () => {
            lines = (await logicalLines(page, paneKey)) ?? [];
            return lines.some((line) => line.includes('E2E-READY'));
          },
          WAIT_MS,
          200,
        ),
        `the remote pane never showed B's ready line; buffer: ${JSON.stringify(lines).slice(-300)}`,
      );
      log('remote pane shows B ✓, no empty state ✓');

      phase('4. typing in the pane reaches B');
      await pane.locator('.xterm').click();
      const marker = `m${Date.now().toString(36)}`;
      await page.keyboard.type(marker);
      await page.keyboard.press('Enter');
      assert(
        await pollUntil(
          async () => {
            lines = (await logicalLines(page, paneKey)) ?? [];
            return lines.join('').replace(/ECHO:/g, '').includes(marker);
          },
          WAIT_MS,
          200,
        ),
        `B never echoed ${marker}; buffer: ${JSON.stringify(lines).slice(-300)}`,
      );
      log(`marker ${marker} echoed by B ✓`);
    } finally {
      appC2.close();
    }
  } catch (error) {
    if (b) {
      const file = join(b.userData, 'server.log');
      if (existsSync(file)) log('b server.log tail:\n', readFileSync(file, 'utf8').slice(-8000));
    }
    throw error;
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await b?.stop();
  }
}

await runScenario(
  'net-machines-open-fresh',
  ({ page, userDataDir, log }) => run(page, userDataDir, log),
  {
    // A blank profile with no folder on the command line: the launch adds no local session.
    openFolder: false,
    env: {
      ...process.env,
      CONDUIT_SSH_PATH: process.execPath,
      CONDUIT_E2E_SSH_ARGS_PREFIX: JSON.stringify([FAKE_SSH]),
    },
  },
);
