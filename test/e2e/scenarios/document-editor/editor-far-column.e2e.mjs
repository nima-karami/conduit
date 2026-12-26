/**
 * A symbol far along a long line: the caret Monaco paints sits on the glyph it belongs to, and a
 * real Ctrl+click on it navigates.
 *
 * Monaco measures its font once, synchronously, and caches the reading for the whole window. The
 * editor font is a web font, so the first reading was taken against the fallback (Consolas,
 * 7.15 px at 13 px vs JetBrains Mono's 7.8) and every caret, selection and hit-test coordinate
 * then drifted ~0.65 px per column — 50+ px by column 80. The same drift made the e2e pointer
 * helper land on the wrong token past the first few columns; `pointOn` now reads the painted glyph.
 *
 * Run: `npm run build`, then `node test/e2e/run-smoke.mjs editor-far-column`.
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  glyphAt,
  observe,
  openViaTree,
  placeCursor,
  pointOn,
  tapIndex,
  waitForIndexReady,
} from '../../goto-matrix.mjs';
import { assert, openSession, pollUntil, runScenario } from '../../harness.mjs';

const PAD = 'x'.repeat(120);

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'conduit-farcol-'));
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { strict: true, module: 'esnext', target: 'es2022' },
      include: ['*.ts'],
    }),
  );
  writeFileSync(
    join(root, 'a.ts'),
    [
      "import { farTarget, nearDecoy } from './target';",
      '',
      `export const padded = ['${PAD}', nearDecoy(), farTarget()];`,
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(root, 'target.ts'),
    [
      'export function nearDecoy(): number {',
      '  return 0;',
      '}',
      '',
      'export function farTarget(): number {',
      '  return 1;',
      '}',
      '',
    ].join('\n'),
  );
  return root.replace(/\\/g, '/');
}

runScenario('editor-far-column', async ({ page, log }) => {
  const root = makeFixture();
  const a = `${root}/a.ts`;
  await tapIndex(page);
  await openSession(page, { path: root });
  await waitForIndexReady(page, log, root);
  await openViaTree(page, root, ['a.ts']);
  await page.evaluate(() => document.fonts.ready);
  // A web font's `loadingdone` and the re-layout it triggers can land after `ready` resolves;
  // two frames let Monaco apply the remeasure before the caret is placed.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );

  await placeCursor(page, a, 'farTarget()');
  const caretAt = await page.evaluate(() =>
    window.monaco.editor
      .getEditors()
      .find((e) => e.hasTextFocus())
      .getPosition(),
  );
  const glyph = await glyphAt(page, a, caretAt);
  const caret = await page.evaluate(
    () =>
      window.monaco.editor
        .getEditors()
        .find((e) => e.hasTextFocus())
        .getDomNode()
        .querySelector('.cursors-layer .cursor')
        .getBoundingClientRect().left,
  );
  assert(
    caretAt.column > 120 && Math.abs(caret - glyph.left) < 2,
    `the caret at column ${caretAt.column} is painted at x=${caret.toFixed(1)} but its glyph is at x=${glyph.left.toFixed(1)} — Monaco is laying out with a stale font measurement`,
  );
  log(`caret on its glyph at column ${caretAt.column} (Δ ${(caret - glyph.left).toFixed(2)} px) ✓`);

  // The index message can arrive before its sources reach the TS worker. Monaco resolves
  // a Ctrl-hover once per word, so the first hover needs a worker that can find the target.
  // An async page predicate resolves to a Promise, which waitForFunction counts as truthy on its
  // first poll (test/e2e/e2e-predicates.test.ts), so the worker is queried from Node.
  const resolved = await pollUntil(
    () =>
      page.evaluate(async (position) => {
        const monaco = window.monaco;
        const editor = monaco.editor.getEditors().find((candidate) => candidate.hasTextFocus());
        const model = editor?.getModel();
        if (!model) return false;
        const getWorker = await monaco.languages.typescript.getTypeScriptWorker();
        const worker = await getWorker(model.uri);
        const definitions = await worker.getDefinitionAtPosition(
          model.uri.toString(),
          model.getOffsetAt(position),
        );
        return definitions?.some((definition) => definition.fileName.endsWith('/target.ts'));
      }, caretAt),
    30_000,
    250,
  );
  assert(resolved, 'the TS worker never resolved the definition in target.ts');

  const point = await pointOn(page, a, 'farTarget()');
  assert(point.column > 120, `pointOn should target a far column, got ${point.column}`);
  await page.keyboard.down('Control');
  await page.mouse.move(point.x, point.y);
  // The Ctrl-hover link decoration is Monaco's signal that the definition lookup has resolved.
  await page.locator('.monaco-editor .goto-definition-link').first().waitFor({ timeout: 5000 });
  await page.mouse.click(point.x, point.y);
  await page.keyboard.up('Control');
  await page
    .waitForFunction(
      () => {
        const eds = window.monaco?.editor.getEditors() ?? [];
        const ed = eds[eds.length - 1];
        return /target\.ts$/.test(ed?.getModel()?.uri.path ?? '');
      },
      null,
      { timeout: 6000 },
    )
    .catch((error) => {
      if (error.name !== 'TimeoutError') throw error;
    });
  const after = await observe(page);
  assert(
    /target\.ts$/.test(after.path ?? '') && after.line === 5,
    `a real Ctrl+click on farTarget (column ${point.column}) should land on target.ts:5, got ${JSON.stringify(after)}`,
  );
  log(`real Ctrl+click at column ${point.column} → target.ts:5 ✓`);
});
