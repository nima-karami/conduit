// C15: plan comment Reply and Re-attach, and Markdown's two pastes, with real input in Desktop.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  closeApp,
  evaluateMain,
  finishScenario,
  launchApp,
  openSession,
  phase,
  showRightView,
} from '../../harness.mjs';
import { eventually, findings, menuOn } from '../../helpers/editor-controls.mjs';

const { found, finding } = findings('c15-docs');
const PLAN = readFileSync(new URL('../../../fixtures/plan-identity.md', import.meta.url), 'utf8');
const WORDS = 'The part a remark is about.';

async function openFile(page, ...names) {
  await showRightView(page, 'files');
  for (const name of names)
    await page.locator('#right-pane .filerow__name').getByText(name, { exact: true }).click();
}

async function comments(page) {
  phase('Plan comment: Reply and Re-attach');
  await openFile(page, '.conduit', 'plans', 'remarks.md');
  const paragraph = page.locator('.plan__editor:visible').getByText(WORDS, { exact: true });
  await paragraph.hover();
  await page.locator('.plan__gutter').click();
  await page.locator('.plan__composer .rnote-composer__field').fill('first remark');
  await page.keyboard.press('Control+Enter');
  const row = page.locator('.plancomment__row').filter({ hasText: 'first remark' });
  await row.waitFor();
  await menuOn(page, row, 'Reply');
  await row.locator('textarea').last().fill('the answer');
  await page.keyboard.press('Control+Enter');
  await page.locator('.plancomment').getByText('the answer').waitFor();
  await paragraph.click({ clickCount: 3 });
  await page.keyboard.press('Backspace');
  await row.getByRole('button', { name: 'Re-attach to…', exact: true }).waitFor();
  await menuOn(page, row, 'Re-attach to…');
  const picker = page.getByRole('listbox', { name: 'Re-attach to…' });
  await picker.getByRole('option').first().click();
  await row.getByRole('button', { name: 'Re-attach to…', exact: true }).waitFor({
    state: 'detached',
  });
}

async function markdown(page, app, project) {
  phase('Markdown: Paste and Paste as plain text');
  await openFile(page, 'doc.md');
  const body = page.getByText('Plain words here.').filter({ visible: true });
  const written = () => readFileSync(join(project, 'doc.md'), 'utf8');
  const paste = async (label, word) => {
    await evaluateMain(
      app,
      ({ clipboard }, value) =>
        clipboard.write({ text: value, html: `<p><strong>${value}</strong></p>` }),
      word,
    );
    await body.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await menuOn(page, body, label);
    await page.getByText(word).filter({ visible: true }).first().waitFor();
    await page.keyboard.press('Control+s');
    await eventually(() => written().includes(word), `${label} was not saved`);
  };
  await paste('Paste', 'Rich');
  assert(written().includes('**Rich**'), `Paste lost the formatting: ${written()}`);
  await paste('Paste as plain text', 'Bare');
  assert(!written().includes('**Bare**'), 'Paste as plain text kept the formatting');
}

const project = mkdtempSync(join(tmpdir(), 'conduit-docs-'));
mkdirSync(join(project, '.conduit', 'plans'), { recursive: true });
writeFileSync(join(project, '.conduit', 'plans', 'identity.md'), PLAN);
writeFileSync(join(project, '.conduit', 'plans', 'remarks.md'), `# Remarks\n\n${WORDS}\n\nMore.\n`);
writeFileSync(join(project, 'doc.md'), '# Heading\n\nPlain words here.\n');
let launched;
let code = 0;
try {
  launched = await launchApp();
  const { app, page } = launched;
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSession(page, { path: project });
  await finding(page, 'Plan comment rows', () => comments(page));
  await finding(page, 'Markdown pastes', () => markdown(page, app, project));
  assert.equal(found.length, 0, found.join('\n'));
} catch (error) {
  console.error(error);
  code = 1;
} finally {
  if (launched) await closeApp(launched.app);
}
await finishScenario(code);
