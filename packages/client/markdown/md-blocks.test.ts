import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureVariants } from '../../../test/fixtures/markdown/md-fixture-variants.mjs';
import { splitMarkdown } from './md-blocks';

const FIXTURE = readFileSync(
  path.join(__dirname, '../../../test/fixtures/markdown/all-constructs.md'),
  'utf8',
);

// The fixture's top-level blocks in order. md-editor-render.test.ts writes the same list out for
// the editor's top-level nodes: the two must agree, or every edit is refused.
const FIXTURE_KINDS = [
  'frontmatter',
  'prose', // # Heading one
  'prose', // setext
  'prose', // ###
  'prose', // ####
  'prose', // #####
  'prose', // ######
  'prose', // paragraph
  'list', // * star bullet …
  'list', // 5. five …
  'list', // tasks
  'prose', // plain quote
  'prose', // NOTE alert
  'prose', // WARNING alert
  'prose', // table
  'code', // ts
  'code', // tilde python
  'code', // indented
  'diagram', // mermaid
  'math', // $$
  'raw', // <details>
  'raw', // html comment
  'prose', // image
  'prose', // ***
  'prose', // footnote reference
  'raw', // footnote definition
  'raw', // reference definition
];

describe('splitMarkdown', () => {
  it('fixture splits into its top-level blocks with kinds', () => {
    expect(splitMarkdown(FIXTURE).map((b) => b.kind)).toEqual(FIXTURE_KINDS);
  });

  it('offsets cover the frontmatter and slice the source exactly', () => {
    const blocks = splitMarkdown(FIXTURE);
    expect(blocks[0]).toMatchObject({ kind: 'frontmatter', start: 0 });
    for (const b of blocks) expect(FIXTURE.slice(b.start, b.end)).toBe(b.source);
  });

  it('ordered list exposes items and ordered=true', () => {
    const list = splitMarkdown(FIXTURE).find((b) => b.kind === 'list' && b.ordered);
    expect(list?.items?.map((i) => i.source)).toEqual(['5. five', '6. six', '7. seven']);
  });

  it('$$ block is math; single $ stays prose', () => {
    const kinds = splitMarkdown('$$\nx\n$$\n\ncosts $5 and $6\n').map((b) => b.kind);
    expect(kinds).toEqual(['math', 'prose']);
  });

  it('CRLF variant gives the same kinds', () => {
    expect(splitMarkdown(fixtureVariants(FIXTURE).crlf).map((b) => b.kind)).toEqual(FIXTURE_KINDS);
  });
});

it('reference definition and html comment are raw', () => {
  const text = '[ref]: /target\n\n<!-- hidden -->';
  expect(splitMarkdown(text).map(({ kind }) => kind)).toEqual(['raw', 'raw']);
});

it('empty text gives no blocks', () => {
  expect(splitMarkdown('')).toEqual([]);
});

it('BOM variant gives the same kinds and offsets that slice the BOM text exactly', () => {
  const text = fixtureVariants(FIXTURE).bom;
  const blocks = splitMarkdown(text);
  expect(blocks.map(({ kind }) => kind)).toEqual(FIXTURE_KINDS);
  expect(blocks[0].start).toBe(1);
  for (const block of blocks) {
    expect(text.slice(block.start, block.end)).toBe(block.source);
    for (const item of block.items ?? []) {
      expect(text.slice(item.start, item.end)).toBe(item.source);
    }
  }
});

it('fixture reports the precise top-level shapes', () => {
  expect(splitMarkdown(FIXTURE).map((block) => block.shape)).toEqual([
    'yaml',
    'heading:1',
    'heading:2',
    'heading:3',
    'heading:4',
    'heading:5',
    'heading:6',
    'paragraph',
    'list:false',
    'list:true',
    'list:false',
    'blockquote',
    'alert:note',
    'alert:warning',
    'table',
    'code',
    'code',
    'code',
    'code',
    'math',
    'html',
    'html',
    'paragraph',
    'thematicBreak',
    'paragraph',
    'footnoteDefinition',
    'definition',
  ]);
});
