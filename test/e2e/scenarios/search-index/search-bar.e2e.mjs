/**
 * search-bar — the search bar by real mouse and keyboard: it opens under the app bar, teaches its
 * signs, searches text in the agent's folder, opens what it finds, hands over to Files and goes to
 * a file of another agent.
 * See docs/specs/2026-12-26-ui-polish-and-search.md §8 and §9.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, fixtureMkdtemp, openSession, pollUntil, runScenario } from '../../harness.mjs';

const numbered = (count, special) =>
  `${Array.from({ length: count }, (_, i) => special[i + 1] ?? `// line ${i + 1}`).join('\n')}\n`;

/** The point in the middle of an element, once nothing above it takes the pointer. */
async function middle(locator, what) {
  await locator.waitFor({ state: 'visible', timeout: 15000 });
  let box;
  let last = '';
  const hit = await pollUntil(async () => {
    box = await locator.boundingBox();
    const at = JSON.stringify(box);
    const still = at === last;
    last = at;
    if (!box || !still) return false;
    return locator.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return el.contains(top);
    });
  }, 8000);
  assert(hit, `${what} is on screen with nothing over it: ${JSON.stringify(box)}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
}

async function press(page, locator, what) {
  const { x, y } = await middle(locator, what);
  await page.mouse.click(x, y);
}

runScenario('search-bar', async ({ page, log }) => {
  const root = fixtureMkdtemp('conduit-search-bar-');
  writeFileSync(join(root, 'alpha.ts'), numbered(200, { 150: 'const retryLimit = 3;' }));
  writeFileSync(
    join(root, 'beta.ts'),
    numbered(40, { 7: 'const RetryLimit = 4;', 30: 'retryLimit();' }),
  );
  writeFileSync(join(root, 'many.txt'), 'manyhits\n'.repeat(230));
  const elsewhere = fixtureMkdtemp('conduit-search-bar-other-');
  writeFileSync(join(elsewhere, 'gamma.ts'), 'export const gamma = 3;\n');
  const otherAgent = await openSession(page, { path: elsewhere });
  const agent = await openSession(page, { path: root });

  // A search that closes fades in an inert copy, which can still be there when the next one opens.
  const live = (selector) => page.locator(`${selector}:not([inert], [inert] *)`);
  const field = live('.palette__field');
  const input = live('.palette__input');
  const drop = live('.palette__drop');
  const rows = live('.palette__list .palette__row');
  const titles = () => live('.palette__list .palette__title').allTextContents();
  const active = live('.palette__row[aria-selected="true"]');
  const activeGroup = () =>
    page
      .locator('.palette__group', { has: page.locator('[aria-selected="true"]') })
      .getAttribute('aria-label');
  const chip = live('.palette__chip');
  const sign = (text) =>
    rows.filter({ has: page.locator('.palette__sign').getByText(text, { exact: true }) });
  const toggle = (name) => page.getByRole('button', { name, exact: true });
  const inputFocused = () => input.evaluate((el) => el === document.activeElement);
  const closed = () => input.waitFor({ state: 'detached', timeout: 5000 });
  const blur = () => page.evaluate(() => document.activeElement?.blur());
  const found = async (expected, what) => {
    const want = JSON.stringify([...expected].sort());
    let got;
    const ok = await pollUntil(async () => {
      got = JSON.stringify((await titles()).sort());
      return got === want;
    }, 15000);
    assert(ok, `${what}: ${got}, wanted ${want}`);
  };

  // ── Opening ──
  await press(page, page.locator('.topbar .omnibar'), 'the search field of the app bar');
  await input.waitFor();
  assert(await inputFocused(), 'a click on the field gives the search the keyboard');
  assert((await input.getAttribute('placeholder')) === 'Search', 'the placeholder is "Search"');
  const top = await middle(rows.first(), 'the first row');
  const fieldBox = await field.boundingBox();
  const dropBox = await drop.boundingBox();
  const view = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert(
    dropBox.y >= fieldBox.y + fieldBox.height - 2 &&
      top.box.y >= fieldBox.y + fieldBox.height - 2 &&
      dropBox.x < fieldBox.x + fieldBox.width &&
      dropBox.x + dropBox.width > fieldBox.x &&
      dropBox.y + dropBox.height <= view.height,
    `the list hangs under the field, inside the window: ${JSON.stringify({ fieldBox, dropBox, view })}`,
  );
  await page.keyboard.press('Escape');
  await closed();
  await blur();
  await page.keyboard.press('Control+P');
  await input.waitFor();
  assert(await inputFocused(), 'Ctrl+P gives the search the keyboard');
  log('opens by click and by Ctrl+P, under the field ✓');

  // ── The signs teach ──
  await press(page, sign('#'), 'the # row');
  await chip.getByText('Text in files').waitFor();
  assert((await input.inputValue()) === '', 'the sign is a chip, not text in the field');
  assert(await inputFocused(), 'the field keeps the keyboard after a row chose the sign');
  const chipBox = await chip.boundingBox();
  assert(
    chipBox.x + chipBox.width <= (await input.boundingBox()).x + 1,
    'the chip stands before the words',
  );
  await page.keyboard.press('Backspace');
  await chip.waitFor({ state: 'detached' });
  await middle(sign('#'), 'the signs are back');
  log('choosing # makes a chip and Backspace takes it away ✓');

  // ── Text, Match case ──
  await page.keyboard.type('#retryLimit');
  await found(
    ['const retryLimit = 3;', 'const RetryLimit = 4;', 'retryLimit();'],
    'text of the folder',
  );
  await press(page, toggle('Match case'), 'Match case');
  await found(['const retryLimit = 3;', 'retryLimit();'], 'with Match case');
  assert(await inputFocused(), 'a toggle leaves the keyboard in the field');
  await press(page, toggle('Match case'), 'Match case again');
  await found(
    ['const retryLimit = 3;', 'const RetryLimit = 4;', 'retryLimit();'],
    'without Match case again',
  );
  log('# finds text and Match case changes what is found ✓');

  // ── Tab ──
  await middle(active, 'the selected row');
  const first = await activeGroup();
  await page.keyboard.press('Tab');
  const second = await activeGroup();
  assert(first !== second, `Tab goes to the next group, stayed in ${first}`);
  await middle(active, 'the row Tab selected');
  await page.keyboard.press('Shift+Tab');
  assert((await activeGroup()) === first, 'Shift+Tab goes back a group');
  log('Tab and Shift+Tab step through the groups ✓');

  // ── An expression that is not one ──
  await press(page, toggle('Regular expression'), 'Regular expression');
  await found(
    ['const retryLimit = 3;', 'const RetryLimit = 4;', 'retryLimit();'],
    'as an expression',
  );
  await page.keyboard.type('(');
  const invalid = live('.palette__invalid');
  await middle(invalid, '"Not a valid expression"');
  assert((await input.getAttribute('aria-invalid')) === 'true', 'the field says it is invalid');
  const said = await invalid.boundingBox();
  const around = await field.boundingBox();
  assert(
    said.y >= around.y - 1 && said.y + said.height <= around.y + around.height + 1,
    `it is said on the field: ${JSON.stringify({ said, around })}`,
  );
  await found(
    ['const retryLimit = 3;', 'const RetryLimit = 4;', 'retryLimit();'],
    'the old rows stay',
  );
  await page.keyboard.press('Backspace');
  await invalid.waitFor({ state: 'detached' });
  await press(page, toggle('Regular expression'), 'Regular expression off');
  log('an invalid expression is said on the field and the rows stay ✓');

  // ── Opening behind, then opening ──
  const tab = (name) => page.locator('.tabbar [role="tab"]').filter({ hasText: name });
  const chosen = page.locator('.tabbar [role="tab"][aria-selected="true"]');
  const select = async (title) => {
    const row = rows.filter({ hasText: title });
    const { x, y } = await middle(row, title);
    await page.mouse.move(x, y);
    await row.and(active).waitFor();
  };
  assert((await tab('beta.ts').count()) === 0, 'beta.ts is not open yet');
  const before = await chosen.allTextContents();
  await select('retryLimit();');
  await page.keyboard.press('Control+Enter');
  await tab('beta.ts').waitFor();
  assert(await input.isVisible(), 'the bar stays open after Ctrl+Enter');
  await middle(active, 'the list after Ctrl+Enter');
  assert(await inputFocused(), 'the field keeps the keyboard after Ctrl+Enter');
  assert(
    JSON.stringify(await chosen.allTextContents()) === JSON.stringify(before),
    'Ctrl+Enter leaves the tab in front as it was',
  );
  log('Ctrl+Enter opens behind with the bar open ✓');

  await select('const retryLimit = 3;');
  await page.keyboard.press('Enter');
  await closed();
  await tab('alpha.ts').and(chosen).waitFor();
  let caret;
  const atLine = await pollUntil(async () => {
    caret = await page.evaluate(() => {
      const editor = window.monaco?.editor
        .getEditors()
        .find((e) => e.getModel()?.uri.path.endsWith('/alpha.ts'));
      if (!editor) return null;
      const position = editor.getPosition();
      const spot = editor.getScrolledVisiblePosition(position);
      if (!spot) return null;
      const node = editor.getDomNode();
      const r = node.getBoundingClientRect();
      const under = document.elementFromPoint(
        r.x + spot.left + 1,
        r.y + spot.top + spot.height / 2,
      );
      return {
        line: position.lineNumber,
        column: position.column,
        seen: node.contains(under) && spot.top >= 0 && spot.top + spot.height <= r.height,
      };
    });
    return caret?.line === 150 && caret.column === 7 && caret.seen;
  }, 15000);
  assert(atLine, `Enter opens alpha.ts at line 150, column 7, on screen: ${JSON.stringify(caret)}`);
  log('Enter opens the file at the line ✓');

  // ── Escape ──
  const inEditor = () => page.evaluate(() => !!document.activeElement?.closest('.monaco-editor'));
  await press(
    page,
    page.locator('.monaco-editor .view-line', { hasText: 'const retryLimit' }),
    'the line in the editor',
  );
  assert(await inEditor(), 'the editor has the keyboard');
  await page.keyboard.press('Control+P');
  await input.waitFor();
  await page.keyboard.type('#retry');
  await chip.waitFor();
  await page.keyboard.press('Escape');
  await chip.waitFor({ state: 'detached' });
  assert((await input.inputValue()) === '', 'the first Escape clears the words');
  assert(await input.isVisible(), 'the first Escape leaves the bar open');
  await page.keyboard.press('Escape');
  await closed();
  assert(await pollUntil(inEditor, 5000), 'the second Escape gives the editor its keyboard back');
  log('Escape clears, then closes and gives focus back ✓');

  // ── Open in Files ──
  await page.keyboard.press('Control+P');
  await input.waitFor();
  await page.keyboard.type('#manyhits');
  await press(page, toggle('Match case'), 'Match case before Open in Files');
  const more = rows.filter({ hasText: 'Open in Files' });
  const list = live('.palette__list');
  // The answer comes in parts, and the next is asked for only as the end of the list comes near.
  const listAt = await middle(rows.first(), 'the rows');
  await page.mouse.move(listAt.x, listAt.y);
  const inList = async () => {
    if (!(await more.count())) return false;
    const [row, box] = [await more.boundingBox(), await list.boundingBox()];
    return !!row && !!box && row.y >= box.y && row.y + row.height <= box.y + box.height + 1;
  };
  const place = () => list.evaluate((el) => `${el.scrollTop} of ${el.scrollHeight}`);
  for (let turn = 0; turn < 80 && !(await inList()); turn++) {
    const before = await place();
    await page.mouse.wheel(0, 1200);
    // At the end of the list the wheel moves nothing until the next part is there.
    await pollUntil(async () => (await place()) !== before || (await inList()), 5000);
  }
  assert(await inList(), 'the wheel reaches the last row, which opens the search in Files');
  assert((await more.innerText()).includes('200 shown'), 'the last row says how many are shown');
  await press(page, more, '"Open in Files"');
  await closed();
  const box = page.locator('.search__inputbox textarea').first();
  await middle(box, 'the search field of Files');
  assert((await box.inputValue()) === 'manyhits', 'Files has the words');
  assert(
    (await page
      .locator('.search__toggles button[title="Match case"]')
      .getAttribute('aria-pressed')) === 'true',
    'Files has Match case on, as the bar had',
  );
  log('"Open in Files" takes the words and the toggles to Files ✓');

  // ── A file of another agent ──
  const inFront = (id) =>
    page.locator(`[data-agent-tree] .session[data-sessionid="${id}"][aria-current="true"]`);
  await inFront(agent).waitFor();
  assert((await tab('gamma.ts').count()) === 0, 'gamma.ts is not open yet');
  // A field that is typed in keeps the keys to itself.
  await blur();
  await page.keyboard.press('Control+P');
  await input.waitFor();
  await page.keyboard.type('~/gamma');
  await found(['gamma.ts'], 'the file of the other agent');
  await select('gamma.ts');
  await page.keyboard.press('Enter');
  await closed();
  await middle(inFront(otherAgent), 'the other agent, now in front');
  await middle(tab('gamma.ts').and(chosen), "the file's tab");
  await middle(
    page.locator('.monaco-editor .view-line', { hasText: 'gamma' }),
    'the line of the file',
  );
  log('~/ goes to the agent that has the file ✓');
});
