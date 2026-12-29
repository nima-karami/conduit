// @vitest-environment jsdom
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Editor, editorViewCtx, parserCtx, rootCtx } from '@milkdown/kit/core';
import { replaceAll } from '@milkdown/kit/utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fixtureVariants } from '../../../test/fixtures/markdown/md-fixture-variants.mjs';
import * as blocks from './md-blocks';
import type { MarkdownBase } from './md-editor-emit';
import { markdownEmission } from './md-editor-plugins';
import { markdownPreset, mdParsed } from './md-editor-schema';

const repo = path.join(__dirname, '../../..');
const fixture = readFileSync(path.join(repo, 'test/fixtures/markdown/all-constructs.md'), 'utf8');

let editor: Editor;
let text = '';
let base: MarkdownBase | undefined;
beforeEach(async () => {
  text = '';
  editor = await Editor.make()
    .config((ctx) => ctx.set(rootCtx, document.createElement('div')))
    .use(markdownPreset)
    .use(
      markdownEmission({
        text: () => text,
        reloading: () => true,
        emit: () => {},
        refuse: () => {},
        baseChanged(next) {
          base = next;
        },
      }),
    )
    .create();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await editor.destroy();
});

/** What the editor's own parser finds, without a view. */
function parsed(source: string) {
  editor.action((ctx) => ctx.get(parserCtx)(source));
  return editor.action((ctx) => ctx.get(mdParsed.key));
}

// A save copies untouched blocks by these offsets, so a difference here would change somebody's file.
it('finds the blocks that a parse of its own finds', () => {
  const edges = [
    '',
    '\n\n',
    '\uFEFF',
    '---\n',
    '---\na: 1\n---',
    '\uFEFF---\r\na: 1\r\n---\r\n\r\ntext',
    'a\rb\r\rc',
    '$x$ and $$y$$\n\n$$\nz\n$$',
    '> [!NOTE]\n> a\n\n> [!note] b\n\n> [!NOTE\n',
    '- a\n\n  b\n- [x] c\n\n1) d\n2) e',
    '| a |\n| - |\n| b |\n\nwww.example.com ~x~ ~~y~~',
    '[a]: b\n[a]: c\n\n[a] [^1] ![a]\n\n[^1]: d\n    e',
    '<div>\n\n*a*\n\n</div>\n\n<!-- b -->',
    '```mermaid\ngraph\n```\n\n~~~\nopen',
    '\ta\n\n\u00a0\n\u0000\n\ud800',
  ];
  const files = execFileSync('git', ['ls-files', '-z', '*.md'], { cwd: repo, encoding: 'utf8' })
    .split('\0')
    .filter((file, index) => file && index % 12 === 0)
    .map((file) => readFileSync(path.join(repo, file), 'utf8'))
    .filter((source) => source.length < 30_000);
  // Pieces of the fixture in another order, cut anywhere.
  let seed = 7;
  const random = (max: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % max;
  };
  const mixed = Array.from({ length: 60 }, () =>
    Array.from({ length: 6 }, () => {
      const from = random(fixture.length);
      return fixture.slice(from, from + random(400));
    }).join(random(2) ? '\n\n' : ''),
  );
  // As text: comparing thousands of blocks one by one takes longer than parsing them.
  for (const source of [...Object.values(fixtureVariants(fixture)), ...edges, ...files, ...mixed])
    expect(JSON.stringify(parsed(source))).toBe(
      JSON.stringify({ text: source, blocks: blocks.splitMarkdown(source) }),
    );
}, 60_000);

it('opens and reloads a text without parsing it again', () => {
  const again = vi.spyOn(blocks, 'splitMarkdown');
  const seen: (MarkdownBase | undefined)[] = [];
  for (const source of [fixture, `# Changed\r\n\r\n${fixture}`]) {
    text = source;
    editor.action(replaceAll(source, true));
    seen.push(base);
  }
  expect(again).not.toHaveBeenCalled();
  for (const one of seen) expect(one?.blocks).toEqual(blocks.splitMarkdown(one?.text ?? ''));
  expect(seen.map((one) => one?.text)).toEqual([fixture, `# Changed\r\n\r\n${fixture}`]);
});

it('uses nothing that was parsed out of another text, such as a paste', () => {
  text = 'one\n\ntwo';
  editor.action(replaceAll(text, true));
  editor.action((ctx) => ctx.get(parserCtx)('pasted'));
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.updateState(view.state.reconfigure({}));
  });
  expect(base?.blocks.map((block) => block.source)).toEqual(['one', 'two']);
});
