// C15: the Editor menu's navigation, blame and change rows, Review's folds, search and Discard all, and the
// agent menu's split and reveal, with real input in signed-in Desktop.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  evaluateMain,
  finishScenario,
  fixtureMkdtemp,
  phase,
  showRightView,
} from '../../harness.mjs';
import {
  agentRow,
  button,
  eventually,
  findings,
  LINE_AGENT,
  localEcho,
  makeRepo,
  menuEntry,
  menuOn,
} from '../../helpers/editor-controls.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { patchMain } from '../../main-process-patch.mjs';

const { found, finding } = findings('c15-rows');

async function openFile(page, name) {
  await showRightView(page, 'files');
  await page.locator('#right-pane .filerow__name').getByText(name, { exact: true }).click();
}

async function review(page, folder) {
  phase('Review: folds, search, Discard all');
  writeFileSync(join(folder, 'kept.txt'), 'first\nfourth\n');
  await showRightView(page, 'changes');
  const pane = page.locator('#right-pane');
  await button(pane, 'Refresh changes').click();
  await button(pane, 'Review changes').click();
  const view = page.locator('.review:visible').first();
  const card = view.locator('.rcard[data-path="kept.txt"]');
  const toggle = card.locator('.rcard__toggle');
  const more = async (label) => {
    await button(view, 'More review actions').click();
    await menuEntry(page, label).click();
  };
  await more('Collapse all');
  await eventually(
    async () => (await toggle.getAttribute('aria-expanded')) === 'false',
    'Review Collapse all',
  );
  await more('Expand all');
  await eventually(
    async () => (await toggle.getAttribute('aria-expanded')) === 'true',
    'Review Expand all',
  );
  await button(view, 'Search changed lines').click();
  await page.keyboard.type('fourth');
  await eventually(
    async () => /1.*1/.test(await view.locator('.review__searchstatus').innerText()),
    'Review search found nothing',
  );
  await button(view, 'Close search').click();
  await button(view, 'More actions').click();
  await menuEntry(page, 'Discard all changes…').click();
  await page.locator('.confirm').locator('button').last().click();
  await eventually(
    () => readFileSync(join(folder, 'kept.txt'), 'utf8') === 'first\n',
    'Discard all left a change',
  );
}

async function editorRows(page, check) {
  phase('Editor menu: navigation, blame and change rows');
  await openFile(page, 'nav.ts');
  const editor = page.locator('.monaco-editor:visible').first();
  const line = (text) => editor.locator('.view-line', { hasText: text }).first();
  await line('class Square').waitFor();
  const cursorOn = (text) =>
    eventually(async () => {
      const at = await editor.locator('.cursor').first().boundingBox();
      return Math.abs(at.y - (await line(text).boundingBox()).y) < 3;
    }, `The cursor did not reach “${text}”`);
  const word = (of, text) => line(of).getByText(text, { exact: true }).first();
  const peeked = async (from, label) => {
    await menuOn(page, from, label);
    const peek = editor.locator('.peekview-widget').first();
    await peek.waitFor();
    await peek.locator('.codicon-close').click();
    await peek.waitFor({ state: 'hidden' });
  };
  await check('Editor Go to Definition', async () => {
    await line('class Square').click();
    await menuOn(page, word('one.area', 'one'), 'Go to Definition');
    await cursorOn('const one');
  });
  await check('Editor Go to Type Definition', async () => {
    await line('class Square').click();
    await menuOn(page, word('one.area', 'one'), 'Go to Type Definition');
    await cursorOn('interface Shape');
  });
  await check('Editor Go to Implementations', async () => {
    await menuOn(page, word('interface', 'Shape'), 'Go to Implementations');
    await cursorOn('class Square');
  });
  await check('Editor Go to References', () => peeked(word('one.area', 'one'), 'Go to References'));
  await check('Editor Peek Definition', () => peeked(word('one.area', 'one'), 'Peek Definition'));
  await check('Editor Find All References', () =>
    peeked(word('one.area', 'one'), 'Find All References'),
  );
  await check('Editor Toggle Git Blame', async () => {
    await line('class Square').click();
    await menuOn(page, line('class Square'), 'Toggle Git Blame');
    await editor.locator('.blame-lens', { hasText: 'Fixture' }).waitFor();
    await menuOn(page, line('class Square'), 'Toggle Git Blame');
  });
  await openFile(page, 'changes.txt');
  const changed = page.locator('.monaco-editor:visible').first();
  const at = (text) => changed.locator('.view-line', { hasText: text }).first();
  await at('line 1 ').waitFor();
  // The marks come from git after the text does, and the menu offers changes only once they are in.
  await changed.locator('.cdec').first().waitFor();
  const reached = (text) =>
    eventually(async () => {
      const cursor = await changed.locator('.cursor').first().boundingBox();
      return Math.abs(cursor.y - (await at(text).boundingBox()).y) < 3;
    }, `The cursor did not reach “${text}”`);
  await check('Editor change rows', async () => {
    await at('line 1 ').click();
    await menuOn(page, at('line 1 '), 'Next change');
    await reached('edited 5 ');
    await menuOn(page, at('edited 5 '), 'Next change');
    await reached('edited 15 ');
    await menuOn(page, at('edited 15 '), 'Previous change');
    await reached('edited 5 ');
    await menuOn(page, at('edited 5 '), 'Peek change');
    await changed.locator('.changepeek').waitFor();
    // Monaco hides its zones from the accessibility tree, so the button has no role to find.
    const close = changed.locator('.changepeek [aria-label="Close"]');
    const shown = await close.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return { box: [box.x, box.width, box.height], top: top?.className, hit: el === top };
    });
    console.log(`[phase] close button ${JSON.stringify(shown)}`);
    assert(shown.hit, `Peek change: its Close button is covered by ${shown.top}`);
    await close.click();
    await changed.locator('.changepeek').waitFor({ state: 'detached' });
  });
}

async function agentMenu(page, app, folder, agent) {
  phase('Agent menu: split, reveal, messages and set up');
  // A second one, so the first is not the active agent and can go beside it.
  await localEcho(page, folder);
  const first = agentRow(page, agent.id);
  await patchMain(app, ({ shell }) => {
    globalThis.__revealed = [];
    shell.openPath = async (path) => {
      globalThis.__revealed.push(path);
      return '';
    };
    shell.showItemInFolder = (path) => globalThis.__revealed.push(path);
  });
  const reveal = { win32: 'Reveal in Explorer', darwin: 'Reveal in Finder' };
  await menuOn(page, first, reveal[process.platform] ?? 'Show in Files');
  await eventually(
    async () => (await evaluateMain(app, () => globalThis.__revealed)).length === 1,
    'Reveal opened nothing',
  );
  await menuOn(page, first, 'Open in split pane');
  await eventually(
    async () => (await page.locator('.xterm:visible').count()) === 2,
    'Split shows one terminal',
  );
}

const NAV = `interface Shape { area(): number }
class Square implements Shape { area() { return 1; } }
const one: Shape = new Square();
export const total = one.area();
`;
const LINES = Array.from({ length: 20 }, (_, i) => `line ${i + 1} stays`);
let code = 0;
try {
  await twoEngines(
    'editor-controls-rows',
    async ({ page, app }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const home = join(fixtureMkdtemp('editor-controls-rows'), 'near');
      makeRepo(home, 'local-branch');
      const git = (...args) => execFileSync('git', args, { cwd: home });
      writeFileSync(join(home, 'nav.ts'), NAV);
      writeFileSync(join(home, 'changes.txt'), `${LINES.join('\n')}\n`);
      writeFileSync(join(home, 'kept.txt'), 'first\n');
      git('add', 'nav.ts', 'changes.txt', 'kept.txt');
      git('-c', 'user.name=Fixture', '-c', 'user.email=f@example.com', 'commit', '-qm', 'rows');
      const edited = LINES.map((text, i) => (i === 4 || i === 14 ? `edited ${i + 1} now` : text));
      writeFileSync(join(home, 'changes.txt'), `${edited.join('\n')}\n`);
      const agent = await localEcho(page, home);
      const check = (what, run) => finding(page, what, run);
      await check('Editor rows', () => editorRows(page, check));
      await check('Review rows', () => review(page, home));
      await check('Agent menu', () => agentMenu(page, app, home, agent));
      assert.equal(found.length, 0, found.join('\n'));
    },
    {
      prepareDesktop: (dir) =>
        writeFileSync(join(dir, 'agents.json'), JSON.stringify([LINE_AGENT])),
    },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
