/**
 * search-terminals — `$` finds what two real terminals printed, and opening a hit shows that agent
 * with its find bar on that very line. See docs/specs/2026-12-26-ui-polish-and-search.md §8.1.
 */

import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  assert,
  fixtureMkdtemp,
  openSession,
  pollUntil,
  runScenario,
  typeLine,
  waitForOutput,
  writeToTerminal,
} from '../../harness.mjs';

// Printed by a script, so that the command typed to run it holds none of the words searched for.
const FIRST = `
for (let n = 1; n <= 5; n++) {
  console.log('mark-' + n);
  console.log(['equal', 'needle', 'line'].join(' '));
  for (let i = 0; i < 60; i++) console.log('filler ' + n + '.' + i);
}
console.log(['first', 'done'].join('-'));
`;
const SECOND = `
console.log(['other', 'needle', 'line'].join(' '));
console.log(['vanishing', 'words'].join(' '));
console.log(['second', 'done'].join('-'));
`;

runScenario('search-terminals', async ({ page, log }) => {
  await page.evaluate(() => {
    window.__terms = {};
  });
  const start = async (prefix, script) => {
    const root = fixtureMkdtemp(prefix);
    writeFileSync(join(root, 'print.js'), script);
    const id = await openSession(page, { path: root });
    return { id, name: basename(root) };
  };
  const print = async ({ id }, marker) => {
    await typeLine(page, id, 'node print.js');
    await waitForOutput(page, id, marker, 1);
  };
  const first = await start('conduit-find-first-', FIRST);
  await print(first, 'first-done');
  const second = await start('conduit-find-second-', SECOND);
  await print(second, 'second-done');

  // A search that closes fades in an inert copy, which can still be there when the next one opens.
  const live = (selector) => page.locator(`${selector}:not([inert], [inert] *)`);
  const input = live('.palette__input');
  const group = (agent) => live(`.palette__group[aria-label*="${agent.name}"]`);
  const shown = (agent) =>
    page.evaluate((id) => {
      const element = window.__terms[id]?.element;
      if (!element) return false;
      const r = element.getBoundingClientRect();
      return (
        r.width > 0 &&
        element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      );
    }, agent.id);
  const search = async (words) => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Control+P');
    await input.waitFor();
    await page.keyboard.type(`$${words}`);
  };
  const open = async (row) => {
    await row.scrollIntoViewIfNeeded();
    const box = await row.boundingBox();
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    assert(
      await row.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), at),
      'the hit is on screen with nothing over it',
    );
    await page.mouse.click(at.x, at.y);
    await input.waitFor({ state: 'detached', timeout: 5000 });
  };
  /** Where the selection is, and what is above it. */
  const selected = (agent) =>
    page.evaluate((id) => {
      const term = window.__terms[id];
      const at = term.getSelectionPosition();
      if (!at) return null;
      const buffer = term.buffer.active;
      const screen = term.element.querySelector('.xterm-screen').getBoundingClientRect();
      const cell = { w: screen.width / term.cols, h: screen.height / term.rows };
      const x = screen.x + (at.start.x + 0.5) * cell.w;
      const y = screen.y + (at.start.y - buffer.viewportY + 0.5) * cell.h;
      return {
        text: term.getSelection(),
        above: buffer.getLine(at.start.y - 1)?.translateToString(true),
        row: at.start.y,
        inViewport: at.start.y >= buffer.viewportY && at.start.y < buffer.viewportY + term.rows,
        onTop: term.element.contains(document.elementFromPoint(x, y)),
      };
    }, agent.id);
  const findBar = page.locator('.term-find__input:visible');
  const findBarFocused = () =>
    page.evaluate(() => !!document.activeElement?.classList.contains('term-find__input'));

  assert((await shown(second)) && !(await shown(first)), 'the second agent is in front');
  // The hit to open has to start out of view, or finding it would prove nothing about scrolling.
  const hidden = await page.evaluate((id) => {
    const buffer = window.__terms[id].buffer.active;
    for (let y = 0; y < buffer.length; y++)
      if (buffer.getLine(y).translateToString(true) === 'mark-2') return buffer.baseY - y;
    return null;
  }, first.id);
  assert(hidden > 1, `mark-2 has scrolled out of view, ${hidden} rows above the screen`);

  await search('needle line');
  await group(first).locator('.palette__row').nth(4).waitFor({ timeout: 15000 });
  assert((await group(first).locator('.palette__row').count()) === 5, 'five lines of the first');
  await group(second).locator('.palette__row').waitFor();
  assert((await group(second).locator('.palette__row').count()) === 1, 'one line of the second');
  log('$ finds the lines of both terminals, grouped by agent ✓');

  // Newest first: the fourth row is the one under mark-2.
  await open(group(first).locator('.palette__row').nth(3));
  let at;
  const there = await pollUntil(async () => {
    at = (await shown(first)) ? await selected(first) : null;
    return at?.text === 'needle line' && at.above === 'mark-2' && at.inViewport && at.onTop;
  }, 15000);
  assert(there, `the line under mark-2 is selected and in view: ${JSON.stringify(at)}`);
  assert(!(await shown(second)), 'the agent of the hit is in front');
  await findBar.waitFor();
  assert((await findBar.inputValue()) === 'needle line', 'the find bar has the words');
  assert(await pollUntil(findBarFocused, 5000), 'the find bar has the keyboard');
  // The closing bar gives the keyboard back only as it goes, after the find bar opened.
  await page.locator('.palette__input').waitFor({ state: 'detached' });
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  assert(await findBarFocused(), 'the find bar keeps the keyboard');
  const later = await selected(first);
  assert(later?.row === at.row, `the selection stays on its line: ${JSON.stringify(later)}`);
  log('a hit among equal lines, out of view, is selected, shown and searched from ✓');

  await page.keyboard.press('Escape');
  await findBar.waitFor({ state: 'detached' });

  // Only the pane loses the line: the engine keeps what the program printed.
  await writeToTerminal(page, second.id, '\x1b[3J\x1b[2J\x1b[H');
  await search('vanishing words');
  await open(group(second).locator('.palette__row').first());
  const missing = page.locator('.term-find:visible [role="status"]');
  await missing.getByText('Line not found', { exact: true }).waitFor({ timeout: 15000 });
  assert(await shown(second), 'the agent of the hit is in front, found or not');
  const note = await missing.boundingBox();
  assert(
    await missing.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), {
      x: note.x + note.width / 2,
      y: note.y + note.height / 2,
    }),
    '"Line not found" is on screen with nothing over it',
  );
  assert((await selected(second)) === null, 'nothing else is selected');
  log('a line the pane no longer holds gives "Line not found" ✓');
});
