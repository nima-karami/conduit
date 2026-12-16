import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeTab, isDirty, modelValue, setMode, tab, waitFor } from './auto-save-helpers.mjs';
import { assert, fixtureMkdtemp, openSession, runScenario, showRightView } from './harness.mjs';

const source = (name) => `# Title ${name}\n\nAlpha\n\nBeta\n\n- [ ] Task\n\n[Target](target.md)\n`;
const files = [
  'untouched',
  'save',
  'move',
  'checkbox',
  'toggle',
  'outside',
  'link',
  'ime',
  'escape',
];

await runScenario('markdown-live-edit', async ({ page, log }) => {
  const root = fixtureMkdtemp('conduit-live-markdown-');
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  const path = (name) => join(root, `${name}.md`);
  const disk = (name) => readFileSync(path(name), 'utf8');
  for (const name of files) writeFileSync(path(name), source(name));
  writeFileSync(path('target'), '# Linked page\n');
  git('init', '-q');
  git('add', '.');
  await openSession(page, { path: root });
  await showRightView(page, 'files');
  await setMode(page, 'off');

  const content = page.locator('.markdown-editor__content[contenteditable=true]');
  async function open(name) {
    await page
      .locator('.filerow', { has: page.getByText(`${name}.md`, { exact: true }) })
      .first()
      .dblclick({ timeout: 15000 });
    await tab(page, `${name}.md`).and(page.locator('.tab--active')).waitFor({ timeout: 15000 });
    await page
      .locator('.markdown')
      .getByRole('heading', { name: `Title ${name}`, exact: true })
      .waitFor({ timeout: 15000 });
    assert((await content.count()) === 1, 'local markdown should mount an editable page');
  }

  async function typeAtEnd(text) {
    await content.getByText('Alpha', { exact: true }).click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(text);
  }

  const scenarios = [
    [
      'open and close leaves bytes and no dirty dot',
      async () => {
        await open('untouched');
        assert(!(await isDirty(page, 'untouched.md')), 'opening the page should leave it clean');
        await closeTab(page, 'untouched.md');
        await tab(page, 'untouched.md').waitFor({ state: 'detached' });
        assert(
          disk('untouched') === source('untouched'),
          'opening and closing should preserve bytes',
        );
      },
    ],
    [
      'type, Ctrl+S, git diff one line',
      async () => {
        await open('save');
        await typeAtEnd(' edited');
        await waitFor(() => isDirty(page, 'save.md'), 'rendered edit to mark the tab dirty');
        await page.keyboard.press('Control+s');
        await waitFor(
          () => disk('save') === source('save').replace('Alpha', 'Alpha edited'),
          'saved bytes',
        );
        const changed = git('diff', '--', 'save.md')
          .split('\n')
          .filter((line) => /^[+-](?![+-])/.test(line));
        assert(changed.join('\n') === '-Alpha\n+Alpha edited', 'diff should replace one line');
        await waitFor(
          async () => !(await isDirty(page, 'save.md')),
          'saved tab to clear dirty state',
        );
      },
    ],
    [
      'Ctrl+Shift+Up reorders',
      async () => {
        await open('move');
        await content.getByText('Beta', { exact: true }).click();
        await page.keyboard.press('Control+Shift+ArrowUp');
        await page.keyboard.press('Control+s');
        await waitFor(
          () => disk('move') === source('move').replace('Alpha\n\nBeta', 'Beta\n\nAlpha'),
          'block reorder',
        );
      },
    ],
    [
      'checkbox click toggles and saves under autoSave afterDelay',
      async () => {
        await open('checkbox');
        await setMode(page, 'afterDelay', 500);
        try {
          await content.getByRole('checkbox').click();
          await waitFor(
            () => disk('checkbox') === source('checkbox').replace('[ ] Task', '[x] Task'),
            'checkbox autosave',
          );
        } finally {
          await setMode(page, 'off');
        }
      },
    ],
    [
      'source view shows the unsaved text',
      async () => {
        await open('toggle');
        await typeAtEnd(' draft');
        await page.getByRole('button', { name: 'View source', exact: true }).click();
        await page.locator('.viewer__monaco .monaco-editor').waitFor();
        assert(
          (await modelValue(page, 'toggle.md')) ===
            source('toggle').replace('Alpha', 'Alpha draft'),
          'source sees draft',
        );
        assert(disk('toggle') === source('toggle'), 'draft should still be unsaved');
        await page.getByRole('button', { name: 'View rendered', exact: true }).click();
        await content.getByText('Alpha draft', { exact: true }).waitFor();
      },
    ],
    [
      'external write while clean reloads, while dirty shows banner',
      async () => {
        await open('outside');
        const diskEdit = source('outside').replace('Beta', 'From disk');
        writeFileSync(path('outside'), diskEdit);
        await content.getByText('From disk', { exact: true }).waitFor({ timeout: 15000 });
        await typeAtEnd(' draft');
        await waitFor(() => isDirty(page, 'outside.md'), 'draft dirty state');
        writeFileSync(path('outside'), source('outside').replace('Beta', 'New disk version'));
        await page.keyboard.press('Control+s');
        const banner = page.locator('.viewer__banner--warn');
        await banner
          .getByRole('button', { name: 'Reload from disk', exact: true })
          .waitFor({ timeout: 15000 });
        await content.getByText('Alpha draft', { exact: true }).waitFor();
        await banner.getByRole('button', { name: 'Reload from disk', exact: true }).click();
        await content.getByText('New disk version', { exact: true }).waitFor();
        await waitFor(
          async () => !(await isDirty(page, 'outside.md')),
          'reload to clear dirty state',
        );
      },
    ],
    [
      'Ctrl+click opens linked .md, plain click places caret',
      async () => {
        await open('link');
        const link = content.getByText('Target', { exact: true });
        await link.click();
        assert(
          await link.evaluate((el) => el.contains(window.getSelection()?.anchorNode ?? null)),
          'caret should be in link',
        );
        assert(
          (await tab(page, 'target.md').count()) === 0,
          'plain click should keep the current tab',
        );
        await link.click({ modifiers: ['Control'] });
        await content.getByRole('heading', { name: 'Linked page' }).waitFor();
      },
    ],
    [
      'IME composition via CDP Input.imeSetComposition commits text',
      async () => {
        await open('ime');
        await content.getByText('Alpha', { exact: true }).click();
        await page.keyboard.press('End');
        const cdp = await page.context().newCDPSession(page);
        try {
          await cdp.send('Input.imeSetComposition', {
            text: '日本',
            selectionStart: 2,
            selectionEnd: 2,
          });
          await cdp.send('Input.insertText', { text: '日本' });
        } finally {
          await cdp.detach();
        }
        await page.keyboard.press('Control+s');
        await waitFor(
          () => disk('ime') === source('ime').replace('Alpha', 'Alpha日本'),
          'committed IME text',
        );
      },
    ],
    [
      'Esc then Tab leaves the page',
      async () => {
        await open('escape');
        await content.getByText('Alpha', { exact: true }).click();
        await page.keyboard.press('Escape');
        await page.keyboard.press('Tab');
        assert(
          await content.evaluate((el) => !el.contains(document.activeElement)),
          'focus should leave the editor after Escape then Tab',
        );
      },
    ],
  ];

  const failures = [];
  for (const [name, run] of scenarios) {
    try {
      await run();
      log(`PASS ${name}`);
    } catch (error) {
      failures.push(name);
      log(`FAIL ${name}\n${error.stack}`);
    }
  }
  assert(failures.length === 0, `failed scenarios: ${failures.join(', ')}`);
});
