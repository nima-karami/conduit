import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  finishScenario,
  logicalLines,
  openChangesTab,
  phase,
  pollUntil,
  showRightView,
} from '../../harness.mjs';
import { showMachines } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

const LATENCY_MS = 50;
/** So slow that whatever shows in time can't have been asked for by the click. */
const STALLED_MS = 5_000;
const AT_ONCE_MS = 2_500;
/** The engine answers each part of a tree within 2 s, so a shorter silence can be work on the next. */
const QUIET_MS = 4_000;

/**
 * Resolves once nothing has crossed the relay for a while. A frame that a longer delay still holds
 * keeps the later ones from its sender back, and those aren't counted yet.
 */
async function quiet(cloud) {
  let frames = -1;
  const still = await pollUntil(
    () => {
      const was = frames;
      frames = cloud.relayed.frames;
      return frames === was && cloud.relayed.waiting === 0;
    },
    30_000,
    QUIET_MS,
  );
  assert(still, 'The relay never went quiet, so something is still being read ahead');
}

let code = 0;
try {
  await twoEngines('files-ready-on-open', async ({ cloud, page, peer, bName, remote }) => {
    const deep = join(peer.work, 'packages', 'inner', 'deepest');
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, 'far-away.ts'), 'export {};\n');
    const git = (...args) => execFileSync('git', args, { cwd: peer.work, stdio: 'pipe' });
    git('init');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'first');
    writeFileSync(join(peer.work, 'changed.txt'), 'ReadBeforeTheClick\n');

    const name = 'Ready files';
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name,
    });
    assert((await peer.c2.call('sessions.start', { sessionId })).ok);
    const { content } = await showMachines(page);
    const machine = content.getByRole('article', { name: bName, exact: true });
    const row = machine.getByRole('button', { name, exact: true });
    await row.waitFor();
    await page.evaluate(() => {
      window.__terms ??= {};
    });
    cloud.delayRelay(LATENCY_MS);
    await row.click();
    const id = `machine:${remote}:${sessionId}`;
    assert(
      await pollUntil(
        async () => (await logicalLines(page, id))?.some((line) => line.includes('E2E-READY')),
        10_000,
        50,
      ),
      'The terminal did not show',
    );
    await quiet(cloud);

    phase('every folder opens without waiting for the other machine');
    await showRightView(page, 'files');
    // By the name it shows: a change mark is part of a row's accessible name.
    const file = (label) =>
      page
        .locator('#right-pane')
        .getByRole('treeitem')
        .filter({ has: page.getByText(label, { exact: true }) });
    await file('packages').waitFor();
    cloud.delayRelay(STALLED_MS);
    const from = performance.now();
    for (const folder of ['packages', 'inner', 'deepest'])
      await file(folder).click({ timeout: AT_ONCE_MS });
    await file('far-away.ts').waitFor({ timeout: AT_ONCE_MS });
    console.log(`[files-ready] three folders in ${(performance.now() - from).toFixed(0)} ms`);

    phase('a recent change opens without waiting either');
    await openChangesTab(page);
    await page.getByText('changed.txt', { exact: true }).last().click();
    await page
      .locator('.monaco-editor .view-lines')
      .getByText('ReadBeforeTheClick', { exact: true })
      .first()
      .waitFor({ timeout: AT_ONCE_MS });

    phase('a file made in a folder that is closed is there when it is opened');
    cloud.delayRelay(LATENCY_MS);
    await showRightView(page, 'files');
    await file('packages').click();
    await quiet(cloud);
    writeFileSync(join(peer.work, 'packages', 'inner', 'made-later.ts'), '');
    const before = cloud.relayed.frames;
    assert(
      await pollUntil(() => cloud.relayed.frames > before, 5_000, 50),
      'The other machine never told of the new file',
    );
    await quiet(cloud);
    cloud.delayRelay(STALLED_MS);
    await file('packages').click();
    await file('made-later.ts').waitFor({ timeout: AT_ONCE_MS });
    cloud.delayRelay(0);
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
