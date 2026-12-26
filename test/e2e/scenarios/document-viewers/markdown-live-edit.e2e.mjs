import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  fixtureMkdtemp,
  openSession,
  pollUntil,
  runScenario,
  showRightView,
} from '../../harness.mjs';
import {
  closeTab,
  isDirty,
  modelValue,
  setMode,
  tab,
  waitFor,
} from '../../helpers/auto-save-helpers.mjs';
import { evaluateMain, patchMain } from '../../main-process-patch.mjs';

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

await runScenario('markdown-live-edit', async ({ app, page, log }) => {
  await patchMain(app, ({ ipcMain }) => {
    global.__markdownWatchPaths = [];
    ipcMain.on('to-host', (_event, message) => {
      if (message.type === 'watchFiles') global.__markdownWatchPaths = message.paths;
    });
  });
  const root = fixtureMkdtemp('conduit-live-markdown-');
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  const path = (name) => join(root, `${name}.md`);
  const disk = (name) => readFileSync(path(name), 'utf8');
  for (const name of files) writeFileSync(path(name), source(name));
  const lockedBytes = Buffer.concat([Buffer.from(source('locked')), Buffer.from([0xff, 0x0a])]);
  writeFileSync(path('locked'), lockedBytes);
  const refusalSource = '---\n\n# Title refused\n\none\n\ntwo\n\nthree\n\nxyz\n\nlast\n';
  writeFileSync(path('refused'), refusalSource);
  writeFileSync(path('target'), '# Linked page\n');
  git('init', '-q');
  git('add', '.');
  await openSession(page, { path: root });
  await showRightView(page, 'files');
  await setMode(page, 'off');

  await page.evaluate(() => {
    window.__markdownDiskReads = [];
    window.agentDeck.subscribe((message) => {
      if (message.type === 'fileContent') {
        window.__markdownDiskReads.push({ path: message.doc.path, content: message.doc.content });
      }
    });
  });

  const content = page.locator('.markdown-editor__content[contenteditable=true]');
  async function open(name, readOnly = false) {
    await page
      .locator('.filerow', { has: page.getByText(`${name}.md`, { exact: true }) })
      .first()
      .dblclick({ timeout: 15000 });
    await tab(page, `${name}.md`).and(page.locator('.tab--active')).waitFor({ timeout: 15000 });
    await page
      .locator('.markdown h1', { hasText: new RegExp(`^Title ${name}$`) })
      .waitFor({ timeout: 15000 });
    const surface = page.locator(`.markdown-editor__content[contenteditable=${!readOnly}]`);
    await surface.waitFor({ timeout: 15000 });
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
        const beta = content.getByText('Beta', { exact: true });
        await beta.click({ position: { x: 8, y: 8 } });
        assert(
          await beta.evaluate((el) => el.contains(window.getSelection()?.anchorNode ?? null)),
          'clicking Beta should place the caret in the block to move',
        );
        await page.keyboard.press('Control+Shift+ArrowUp');
        const expected = source('move').replace('Alpha\n\nBeta', 'Beta\n\nAlpha');
        assert(
          (await content.locator(':scope > p').allTextContents()).slice(0, 2).join(',') ===
            'Beta,Alpha',
          'the editor should move Beta before Alpha',
        );
        await waitFor(
          () => modelValue(page, 'move.md').then((value) => value === expected),
          'Monaco to receive the reorder',
        );
        await waitFor(() => isDirty(page, 'move.md'), 'the move to mark its tab dirty');
        await page.keyboard.press('Control+s');
        await waitFor(() => disk('move') === expected, 'block reorder');
      },
    ],
    [
      'checkbox click toggles and saves under autoSave afterDelay',
      async () => {
        await setMode(page, 'afterDelay', 500);
        try {
          await open('checkbox');
          const task = content.getByRole('checkbox');
          await task.click();
          assert(await task.isChecked(), 'clicking should check the rendered task');
          const expected = source('checkbox').replace('[ ] Task', '[x] Task');
          await waitFor(
            () => modelValue(page, 'checkbox.md').then((value) => value === expected),
            'Monaco to receive the task edit',
          );
          await waitFor(() => disk('checkbox') === expected, 'checkbox autosave');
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
        await setMode(page, 'afterDelay', 1500);
        try {
          await open('outside');
          await content.getByText('Beta', { exact: true }).click({ position: { x: 8, y: 8 } });
          await waitFor(
            async () =>
              (await evaluateMain(app, () => global.__markdownWatchPaths)).includes(
                path('outside'),
              ),
            'host to subscribe to the open Markdown file',
          );
          const diskEdit = source('outside').replace('Beta', 'From disk');
          writeFileSync(path('outside'), diskEdit);
          await page.waitForFunction(
            ({ name, text }) =>
              window.__markdownDiskReads.some(
                (read) => read.path === name && read.content === text,
              ),
            { name: path('outside'), text: diskEdit },
            { timeout: 10000 },
          );
          await waitFor(
            () => modelValue(page, 'outside.md').then((value) => value === diskEdit),
            'clean Monaco model to reseed',
          );
          await content.getByText('From disk', { exact: true }).waitFor({ timeout: 15000 });
          await typeAtEnd(' draft');
          await waitFor(() => isDirty(page, 'outside.md'), 'draft dirty state');
          const newer = source('outside').replace('Beta', 'New disk version');
          writeFileSync(path('outside'), newer);
          const banner = page.locator('.viewer__banner--warn');
          const reload = banner.getByRole('button', { name: 'Reload from disk', exact: true });
          await reload.waitFor({ timeout: 15000 });
          assert(disk('outside') === newer, 'autosave should preserve the external write');
          await content.getByText('Alpha draft', { exact: true }).waitFor();
          await reload.click({ timeout: 5000 });
          await banner.waitFor({ state: 'hidden' });
          await content.getByText('New disk version', { exact: true }).waitFor();
          await waitFor(
            async () => !(await isDirty(page, 'outside.md')),
            'reload to clear dirty state',
          );
        } finally {
          await setMode(page, 'off');
        }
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
          await content.evaluate(() => {
            const active = document.activeElement;
            return !!active && !active.closest('.viewer, .markdown-editor__exit');
          }),
          'focus should leave the viewer after Escape then Tab',
        );
      },
    ],
    [
      'read-only Markdown scopes select all and refuses typing and checkbox edits',
      async () => {
        await open('locked', true);
        const locked = page.getByRole('textbox', { name: 'locked.md', exact: true });
        await page.locator('.viewer__banner[role=note]', { hasText: 'Read-only' }).waitFor();
        assert(
          (await locked.getAttribute('aria-readonly')) === 'true',
          'textbox should be read-only',
        );
        await locked.getByText('Alpha', { exact: true }).click();
        await page.keyboard.press('Control+a');
        // The editor writes its selection back a moment after a click; that must not undo this one.
        // Its write-back is a task queued by the click, so it has run once two frames have passed.
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
        assert(
          await locked.evaluate((el) => {
            const selection = window.getSelection();
            return (
              !!selection &&
              !selection.isCollapsed &&
              el.contains(selection.anchorNode) &&
              el.contains(selection.focusNode)
            );
          }),
          'select all should stay within the read-only page',
        );
        await page.keyboard.insertText('blocked edit');
        const task = locked.getByRole('checkbox');
        assert(await task.isDisabled(), 'read-only checkbox should be disabled');
        const box = await task.boundingBox();
        assert(box, 'read-only checkbox should be visible');
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        assert(!(await task.isChecked()), 'click should leave the task unchecked');
        await page.keyboard.press('Control+s');
        assert(!(await isDirty(page, 'locked.md')), 'read-only page should stay clean');
        assert(
          readFileSync(path('locked')).equals(lockedBytes),
          'read-only file bytes should stay unchanged',
        );
      },
    ],
    [
      'refused edit lets the user copy Markdown and undo',
      async () => {
        await open('refused');
        await page.evaluate(() => {
          navigator.clipboard.writeText = async (text) => {
            window.__copiedRefusal = text;
          };
        });
        const paragraph = content.getByText('xyz', { exact: true });
        const rules = content.locator(':scope > hr');
        assert((await rules.count()) === 1, 'the fixture should start with one divider');
        await paragraph.click({ position: { x: 8, y: 8 } });
        // The editor takes over a clicked caret a moment later, and would undo a Home before that.
        const isAtStart = async () => {
          await page.keyboard.press('Home');
          return paragraph.evaluate((el) => {
            const { anchorNode, anchorOffset, isCollapsed } = window.getSelection();
            return isCollapsed && el.contains(anchorNode) && anchorOffset === 0;
          });
        };
        assert(
          (await pollUntil(isAtStart, 5000)) && (await isAtStart()),
          'Home should put the caret at the start',
        );
        await page.keyboard.press('Shift+End');
        assert(
          await paragraph.evaluate((el) => {
            const selection = window.getSelection();
            return (
              selection?.toString() === 'xyz' &&
              el.contains(selection.anchorNode) &&
              el.contains(selection.focusNode)
            );
          }),
          'Home and Shift+End should select the paragraph text',
        );
        await page.keyboard.insertText('---');
        const banner = page.locator('.viewer__banner--error', {
          hasText: "Couldn't save this change",
        });
        await banner.waitFor({ timeout: 10000 });
        assert((await rules.count()) === 2, 'the refused divider should remain visible until Undo');
        assert(
          (await modelValue(page, 'refused.md')) === refusalSource,
          'refused text should stay out of Monaco',
        );
        await banner.getByRole('button', { name: 'Copy block text', exact: true }).click();
        await page.waitForFunction(() => window.__copiedRefusal === '---', null, {
          timeout: 10000,
        });
        await banner.getByRole('button', { name: 'Undo last change', exact: true }).click();
        await banner.waitFor({ state: 'hidden' });
        await paragraph.waitFor();
        assert((await rules.count()) === 1, 'undo should remove only the refused divider');
        assert(disk('refused') === refusalSource, 'refused change should never reach the disk');
        assert(!(await isDirty(page, 'refused.md')), 'undo should leave the tab clean');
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
      const editor = await content
        .first()
        .textContent({ timeout: 2000 })
        .catch(() => null);
      const models = await Promise.all(
        ['move', 'checkbox', 'outside'].map(async (file) => ({
          file,
          text: await modelValue(page, `${file}.md`),
          dirty: await tab(page, `${file}.md`)
            .first()
            .getAttribute('class', { timeout: 2000 })
            .catch(() => null),
        })),
      );
      const watchPaths = await evaluateMain(app, () => global.__markdownWatchPaths);
      log(`FAIL ${name}\n${error.stack}\n${JSON.stringify({ editor, models, watchPaths })}`);
    }
  }
  assert(failures.length === 0, `failed scenarios: ${failures.join(', ')}`);
});
