/**
 * role-brief — a session created with a typed role brief launches its CLI with the one-turn
 * prompt exactly once (docs/specs/archive/2026-10-26-conduit-role-brief.md §7; plan T6.2):
 *   New session dialog → Role brief → Text → Start; the fake agent's ARGV record ends
 *   `-- Read your role brief at <file> and follow it.` and the file holds the typed text.
 *   Then `quit` (the fake exits), Relaunch, and the second ARGV record has no prompt.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  evaluateMain,
  motionAtRest,
  runScenario,
  tapBridge,
  typeLine,
} from '../../harness.mjs';
import {
  FAKE_AGENT_ID,
  fakeAgentProfile,
  records,
  until,
} from '../../helpers/conduit-mcp-helpers.mjs';
import { browseAdd, openDialog, tapResults } from '../../helpers/new-session-folders-helpers.mjs';

const BRIEF = 'You manage the fake team';
const PROMPT_RE = /^Read your role brief at (.+) and follow it\.$/;

const userDataDir = fakeAgentProfile('role-brief');

await runScenario(
  'role-brief',
  async ({ app, page, log }) => {
    await tapBridge(page);
    await tapResults(page);
    const work = mkdtempSync(join(tmpdir(), 'role-brief-'));

    await evaluateMain(app, ({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(1280, 620),
    );
    await page.waitForFunction(() => innerHeight === 620);
    await openDialog(page);
    await page.locator('.ns-agent').click();
    await page.locator(`.ns-more__item[data-launcher="${FAKE_AGENT_ID}"]`).click();
    await browseAdd(app, page, [work]);
    await page.locator('.ns-brief-button').click();
    await page.locator('.ns-brief [role="radio"]', { hasText: /^Text$/ }).click();
    const text = page.locator('[aria-label="Role brief text"]');
    await text.fill(BRIEF);
    // Made as tall as it goes, the panel scrolls in the room beside its button.
    await text.evaluate((element) => {
      element.style.height = '500px';
    });
    const panel = page.locator('.popover.ns-brief-panel');
    const isClear = await until(async () => {
      const [frame, button] = [
        await panel.boundingBox(),
        await page.locator('.ns-brief-button').boundingBox(),
      ];
      const isInside = frame.y >= 0 && frame.y + frame.height <= 620;
      const gap = Math.max(frame.y - button.y - button.height, button.y - frame.y - frame.height);
      return isInside && Math.abs(gap) < 1;
    }, 5000);
    assert(isClear, 'the brief panel stands beside its button, all of it in the window');
    await motionAtRest(page, 'the brief panel');
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    await page.locator('.ns__foot .btn--primary').click();
    await page.locator('.modal.ns').first().waitFor({ state: 'detached', timeout: 10_000 });
    const sid = await page.evaluate(
      () => window.__results.find((m) => m.type === 'openRepo:result')?.sessionId,
    );
    assert(sid, 'openRepo:result carries the new sessionId');

    assert(
      await until(() => records(sid, 'ARGV').length > 0, 30_000),
      'the fake agent never recorded its argv',
    );
    const argv = records(sid, 'ARGV')[0].argv;
    assert(
      argv.at(-2) === '--',
      `argv ends with "--" then the prompt (got ${JSON.stringify(argv)})`,
    );
    const match = PROMPT_RE.exec(argv.at(-1));
    assert(match, `the last arg is the role brief prompt (got ${JSON.stringify(argv.at(-1))})`);
    const body = readFileSync(match[1], 'utf8');
    assert(
      body.includes(BRIEF),
      `the brief file holds the typed text (got ${JSON.stringify(body)})`,
    );
    log('first launch: prompt is the last argv entry and the file holds the brief ✓');

    // ARGV is emitted before the fake installs its raw stdin handler.
    assert(
      await until(() => records(sid, 'READY').length > 0, 20_000),
      'the fake agent never became ready to accept quit',
    );
    await typeLine(page, sid, 'quit');
    assert(
      await until(
        () =>
          page.evaluate(
            (id) => (window.__sessions || []).find((s) => s.id === id)?.status === 'exited',
            sid,
          ),
        20_000,
      ),
      'the session never read exited after quit',
    );
    await page.evaluate((id) => window.agentDeck.post({ type: 'relaunch', id }), sid);
    assert(
      await until(() => records(sid, 'ARGV').length >= 2, 30_000),
      'the relaunched fake agent never recorded a second argv',
    );
    const again = records(sid, 'ARGV')[1].argv;
    assert(
      !again.some((a) => a.includes('Read your role brief')),
      `a relaunch must not re-send the brief (got ${JSON.stringify(again)})`,
    );
    log('relaunch: no prompt re-sent ✓');
  },
  { userDataDir },
);
