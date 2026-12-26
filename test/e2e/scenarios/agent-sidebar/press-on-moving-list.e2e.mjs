/**
 * The list of agents holds still while a mouse button is down. Another agent that starts working
 * moves every row, and a row that moves between press and release loses its click.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, phase, runScenario, typeLine } from '../../harness.mjs';
import {
  activeSessionId,
  fakeAgentProfile,
  openFake,
  tapMcp,
  until,
} from '../../helpers/conduit-mcp-helpers.mjs';
import {
  groupByStatus,
  killAll,
  row,
  rowsAtRest,
  sessionOf,
  waitGroup,
} from '../../helpers/sidebar-tree-helpers.mjs';

await runScenario(
  'press-on-moving-list',
  async ({ page }) => {
    await tapMcp(page);
    const open = async (label) =>
      (await openFake(page, mkdtempSync(join(tmpdir(), `press-list-${label}-`)))).sessionId;
    const wanted = await open('wanted');
    const other = await open('other');
    try {
      await groupByStatus(page);
      await waitGroup(page, wanted, 'idle', 'before the press');
      await waitGroup(page, other, 'idle', 'before the press');
      await rowsAtRest(page);
      const before = await row(page, wanted).boundingBox();

      phase('press, let the other agent start, release');
      await page.mouse.move(before.x + 60, before.y + before.height / 2);
      await page.mouse.down();
      await typeLine(page, other, 'busy 4000');
      assert(
        await until(async () => (await sessionOf(page, other))?.busy === true, 10_000),
        'the other agent never started',
      );
      // Two frames: whatever the change draws is on screen by then.
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      const held = await row(page, wanted).boundingBox();
      await page.mouse.up();
      assert(held.y === before.y, `the row moved under the mouse: ${before.y} to ${held.y}`);
      assert(
        await until(async () => (await activeSessionId(page)) === wanted, 5_000),
        'the click on the row was lost',
      );

      phase('the list catches up after the release');
      await waitGroup(page, other, 'working', 'after the release');
    } finally {
      await killAll(page);
    }
  },
  { userDataDir: fakeAgentProfile('press-list') },
);
