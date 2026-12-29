// C15: the Editor's Files, document, tab, Changes, review and history controls with real input in
// Desktop, for an agent on this computer and for one on another machine.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, fixtureMkdtemp, phase, showRightView } from '../../harness.mjs';
import {
  agentRow,
  button,
  eventually,
  item,
  LINE_AGENT,
  localEcho,
  makeRepo,
  remoteEcho,
  visibleControl,
} from '../../helpers/editor-controls.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

const findings = [];
async function finding(page, what, check) {
  try {
    await check();
  } catch (error) {
    await page.screenshot({ path: `.autoloop/runs/c15-${findings.length}.png` });
    console.log(`[phase] FAILED ${what}`);
    findings.push(`${what}: ${error.message}`);
  }
}

const pressEscape = (page) => page.keyboard.press('Escape');
async function menuOn(page, target, label) {
  await target.click({ button: 'right' });
  await item(page, label).click();
}
const disk = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null);
const onDisk = (path, text, what) => eventually(() => disk(path)?.includes(text) ?? false, what);

/** The panel's Refresh and +, and the folder's own ⋯, by mouse and by keyboard. */
async function folderBar(page, agent, pane, folder) {
  phase(`${agent.tag}: the panel’s Refresh and +, the folder’s ⋯`);
  const bar = pane.locator('.files__bar').first();
  const draft = pane.locator('.filerow__input');
  const plus = pane.getByRole('button', { name: 'New file or folder', exact: true });
  const refresh = pane.getByRole('button', { name: 'Refresh files', exact: true });
  const more = bar.locator('.files__bar-more');
  await visibleControl(page, plus, 'New file or folder');
  await visibleControl(page, refresh, 'Refresh files');
  await visibleControl(page, more, 'More for this folder');
  await plus.click();
  await page.getByRole('menuitem', { name: 'Attach directory…', exact: true }).waitFor();
  await page.getByRole('menuitem', { name: 'New file', exact: true }).click();
  await draft.fill('from-plus.txt');
  await draft.press('Enter');
  await eventually(() => existsSync(join(folder, 'from-plus.txt')), `${agent.tag} + New file`);

  await plus.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'New folder', exact: true }).waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await draft.waitFor();
  await page.keyboard.type('zz-from-plus');
  await page.keyboard.press('Enter');
  await eventually(() => existsSync(join(folder, 'zz-from-plus')), `${agent.tag} + New folder`);

  writeFileSync(join(folder, 'refreshed.txt'), 'x\n');
  await refresh.click();
  // The new folder is where the next one would go, so a file beside it is picked first.
  await pane.locator('.filerow__name').getByText('refreshed.txt', { exact: true }).click();

  await more.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: /^New folder (at root of|in) / }).waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await draft.waitFor();
  await page.keyboard.type('zz-by-key');
  await page.keyboard.press('Enter');
  await eventually(() => existsSync(join(folder, 'zz-by-key')), `${agent.tag} ⋯ New folder`);

  writeFileSync(join(folder, 'outside.txt'), 'x\n');
  await more.click();
  await page.getByRole('menuitem', { name: /^Refresh / }).click();
  await pane.locator('.filerow__name').getByText('outside.txt', { exact: true }).waitFor();
}

async function files(page, agent, folder) {
  phase(`${agent.tag}: Files, editing and saving`);
  await agentRow(page, agent.id).click();
  await showRightView(page, 'files');
  const pane = page.locator('#right-pane');
  const file = (name) => pane.locator('.filerow__name').getByText(name, { exact: true });
  const draft = pane.locator('.filerow__input');
  const kept = join(folder, 'kept.txt');

  // First, while no row is chosen: the bar acts on the folder itself.
  await folderBar(page, agent, pane, folder);
  await visibleControl(page, file('kept.txt'), 'File row');
  await file('kept.txt').click();
  const line = (text) => page.locator('.monaco-editor:visible .view-line', { hasText: text });
  await line('first').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(` edited-${agent.tag}`);
  assert(!disk(kept).includes('edited'), 'The file was written before it was saved');
  await page.keyboard.press('Control+s');
  await onDisk(kept, `edited-${agent.tag}`, `${agent.tag} Save wrote nothing`);

  await page.keyboard.type(' again');
  // With auto-save off this computer's save writes without asking (auto-save spec, manual save);
  // its conflict banner is auto-save's, driven in document-editor/auto-save.
  if (agent.tag === 'remote') {
    writeFileSync(kept, 'theirs\n');
    await page.keyboard.press('Control+s');
    const overwrite = button(page, 'Overwrite');
    await visibleControl(page, overwrite, 'Save conflict: Overwrite');
    assert.equal(disk(kept), 'theirs\n', 'The save wrote over a change on disk without asking');
    await overwrite.click();
  } else await page.keyboard.press('Control+s');
  await onDisk(kept, 'again', `${agent.tag} Save wrote nothing`);

  await menuOn(page, file('kept.txt'), 'New file…');
  await draft.fill('made.txt');
  await draft.press('Enter');
  await eventually(() => existsSync(join(folder, 'made.txt')), `${agent.tag} New file`);
  await menuOn(page, file('made.txt'), 'Rename…');
  await draft.fill('renamed.txt');
  await draft.press('Enter');
  await eventually(() => existsSync(join(folder, 'renamed.txt')), `${agent.tag} Rename file`);
  // The blank space under the rows is the folder's own menu.
  const scroll = pane.locator('.rightpane__scroll--files');
  const box = await scroll.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 12, { button: 'right' });
  await item(page, 'New folder…').click();
  await draft.fill('sub');
  await draft.press('Enter');
  await eventually(() => existsSync(join(folder, 'sub')), `${agent.tag} New folder`);

  phase(`${agent.tag}: move into a folder, then delete`);
  // Folders sort first: a drag started before that would pick up whatever row slid under it.
  const names = pane.locator('.filerow__name');
  await eventually(
    async () => (await names.first().innerText()) === 'sub',
    'sub did not sort first',
  );
  const moved = join(folder, 'sub', 'renamed.txt');
  if (agent.tag === 'local') {
    // A drag of a file on this computer is the system's own (file-explorer/native-file-drag).
    await menuOn(page, file('renamed.txt'), 'Cut');
    await menuOn(page, file('sub'), 'Paste into folder');
  } else await file('renamed.txt').dragTo(file('sub'));
  const confirm = page.locator('.confirm');
  await eventually(
    async () => (await confirm.isVisible()) || existsSync(moved),
    `${agent.tag} Move into folder neither asked nor moved`,
  );
  if (await confirm.isVisible()) await page.keyboard.press('Enter');
  await eventually(() => existsSync(moved), `${agent.tag} Move into folder moved nothing`);
  await menuOn(page, file('sub'), 'Delete');
  await confirm.waitFor();
  await confirm.locator('button').last().click();
  // Where the Trash refuses, a second question offers to delete for good.
  const forGood = button(page, 'Delete permanently');
  const gone = () => !existsSync(join(folder, 'sub'));
  await eventually(async () => gone() || (await forGood.isVisible()), `${agent.tag} Delete`);
  if (await forGood.isVisible()) await forGood.click();
  await eventually(gone, `${agent.tag} Delete left the folder`);
  await eventually(
    async () =>
      (await page.locator('.tabbar [role="tab"]', { hasText: 'renamed.txt' }).count()) === 0,
    `${agent.tag} The deleted file kept its tab`,
  );
}

async function tabs(page, agent) {
  phase(`${agent.tag}: tabs, split and Find in files`);
  const tab = page.locator('.tabbar:visible [role="tab"]', { hasText: 'kept.txt' });
  await visibleControl(page, tab.first(), 'File tab');
  const split = button(page, 'Split editor right');
  await visibleControl(page, split.first(), 'Split Editor');
  await split.first().click();
  await eventually(async () => (await page.locator('.tabbar:visible').count()) === 2, 'No split');
  await menuOn(page, page.locator('.tabbar:visible').nth(1).locator('.tab').last(), 'Close');
  await eventually(
    async () => (await page.locator('.tabbar:visible').count()) === 1,
    'Closing its last tab left the second group',
  );
  await tab.first().hover();
  await tab.first().locator('.tab__close').click();
  await eventually(async () => (await tab.count()) === 0, `${agent.tag} Close tab`);

  await page.keyboard.press('Control+Shift+F');
  const search = page.locator('#right-pane').getByPlaceholder('Search in files');
  await search.fill('again');
  const match = page.locator('.searchmatch').first();
  await visibleControl(page, match, 'Search match');
  await match.click();
  await page.locator('.monaco-editor:visible').first().waitFor();
  await page.keyboard.press('Control+p');
  const input = page.locator('.palette__input');
  await input.fill('made-here');
  await page.locator('.palette__row', { hasText: 'made-here.md' }).first().click();
  await page.locator('.tabbar:visible [role="tab"]', { hasText: 'made-here.md' }).first().waitFor();
}

async function changes(page, agent, folder) {
  phase(`${agent.tag}: Changes, diff, review notes, history and branch`);
  const git = (...args) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' });
  git('branch', 'side');
  await showRightView(page, 'changes');
  const pane = page.locator('#right-pane');
  const refresh = button(pane, 'Refresh changes');
  await visibleControl(page, refresh, 'Refresh changes');
  writeFileSync(join(folder, 'fresh.txt'), 'new file\n');
  await refresh.click();
  await pane.getByText('fresh.txt', { exact: true }).first().waitFor();
  await pane.getByText('kept.txt', { exact: true }).first().click();
  await page.locator('.monaco-diff-editor:visible').first().waitFor();

  await button(pane, 'Review changes').click();
  const card = page.locator('.review .rcard[data-path="kept.txt"]');
  await card.first().waitFor();
  const mark = page.locator('#right-pane .review__navrow[data-path="kept.txt"] .review__check');
  await mark.waitFor();
  await eventually(() => mark.isEnabled(), `${agent.tag} Mark reviewed stays disabled`);
  await mark.click();
  const reviewed = page.getByText(/^1 \/ \d+ reviewed$/);
  await eventually(async () => (await reviewed.count()) > 0, `${agent.tag} Mark reviewed`);
  const plus = card.locator('.rline__note[data-note-side="new"]').first();
  await plus.locator('xpath=..').hover();
  await plus.click();
  const composer = page.locator('.rnote-composer__field').first();
  await composer.fill(`note-${agent.tag}`);
  await composer.press('Control+Enter');
  const body = card.locator('.rnote__body');
  await eventually(async () => (await body.count()) === 1, `${agent.tag} Add review note`);
  await card.locator('.rnote__edit').click();
  await composer.fill(`edited note-${agent.tag}`);
  await composer.press('Control+Enter');
  await eventually(
    async () => (await body.innerText()).startsWith('edited'),
    `${agent.tag} Edit review note`,
  );
  await card.locator('.rnote__delete').click();
  await button(page.locator('.confirm'), 'Delete').click();
  await eventually(async () => (await body.count()) === 0, `${agent.tag} Remove review note`);

  await page.keyboard.press('Control+Shift+G');
  const commit = page.locator('.gh__row').filter({ hasText: `first on ${agent.branch}` });
  await visibleControl(page, commit.first(), 'History commit row');
  await commit.first().click();
  await page.locator('.gh__detail .commitview').getByText('kept.txt', { exact: true }).waitFor();

  await showRightView(page, 'changes');
  const chip = page.locator('.statusbar .branch-chip').first();
  await visibleControl(page, chip, 'Switch branch');
  git('stash', '-u');
  await chip.click();
  await page.locator('.branch-chip-menu [role="menuitemradio"]', { hasText: 'side' }).click();
  await eventually(
    () => git('branch', '--show-current').trim() === 'side',
    `${agent.tag} Switch branch`,
  );
}

let code = 0;
try {
  await twoEngines(
    'editor-controls-files',
    async (fixture) => {
      const { page } = fixture;
      await page.setViewportSize({ width: 1440, height: 900 });
      const home = join(fixtureMkdtemp('editor-controls-files'), 'near');
      const farHome = join(fixture.peer.work, 'far');
      for (const [folder, branch] of [
        [home, 'local-branch'],
        [farHome, 'far-branch'],
      ]) {
        makeRepo(folder, branch);
        writeFileSync(join(folder, 'made-here.md'), '# here\n');
      }
      const local = await localEcho(page, home);
      const remote = await remoteEcho(page, fixture, farHome);
      for (const [agent, folder] of [
        [local, home],
        [remote, farHome],
      ]) {
        await finding(page, `${agent.tag} Files`, () => files(page, agent, folder));
        await pressEscape(page);
        await finding(page, `${agent.tag} tabs and search`, () => tabs(page, agent));
        await pressEscape(page);
        await finding(page, `${agent.tag} Changes`, () => changes(page, agent, folder));
        await pressEscape(page);
      }
      assert.equal(findings.length, 0, findings.join('\n'));
    },
    {
      prepareDesktop: (dir) =>
        writeFileSync(join(dir, 'agents.json'), JSON.stringify([LINE_AGENT])),
      peerAgents: [LINE_AGENT],
    },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
