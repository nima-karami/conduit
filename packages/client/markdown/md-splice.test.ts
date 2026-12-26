import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureVariants } from '../../../test/fixtures/markdown/md-fixture-variants.mjs';
import { splitMarkdown } from './md-blocks';
import { type MdSpliceItem, spliceMarkdown } from './md-splice';

const FIXTURE = readFileSync(
  path.join(__dirname, '../../../test/fixtures/markdown/all-constructs.md'),
  'utf8',
);

const keepAll = (text: string): MdSpliceItem[] =>
  splitMarkdown(text).map((b) => ({ kind: 'keep', oldIndex: b.index }));

describe('spliceMarkdown', () => {
  it('all keeps in order returns oldText', () => {
    for (const text of Object.values(fixtureVariants(FIXTURE))) {
      expect(spliceMarkdown(text, splitMarkdown(text), keepAll(text))).toBe(text);
    }
  });

  it('leading blank lines and a missing trailing newline survive an edit to the first and last block', () => {
    const text = '\n\nfirst\n\nlast';
    const blocks = splitMarkdown(text);
    const next = spliceMarkdown(text, blocks, [
      { kind: 'new', source: 'FIRST' },
      { kind: 'new', source: 'LAST' },
    ]);
    expect(next).toBe('\n\nFIRST\n\nLAST');
  });

  it('moving block 3 above block 1 only reorders lines', () => {
    const text = 'one\n\ntwo\n\nthree\n';
    const next = spliceMarkdown(text, splitMarkdown(text), [
      { kind: 'keep', oldIndex: 2 },
      { kind: 'keep', oldIndex: 0 },
      { kind: 'keep', oldIndex: 1 },
    ]);
    expect(next.split('\n').sort()).toEqual(text.split('\n').sort());
    expect(next.startsWith('three')).toBe(true);
  });

  it('list item move keeps each item and the * marker', () => {
    const text = '* a\n* b\n* c\n';
    const next = spliceMarkdown(text, splitMarkdown(text), [
      {
        kind: 'list',
        oldIndex: 0,
        items: [
          { kind: 'keep', oldItem: 2 },
          { kind: 'keep', oldItem: 0 },
          { kind: 'keep', oldItem: 1 },
        ],
      },
    ]);
    expect(next).toBe('* c\n* a\n* b\n');
  });

  it('ordered move renumbers prefixes only', () => {
    const text = '5. five\n6. six\n';
    const next = spliceMarkdown(text, splitMarkdown(text), [
      {
        kind: 'list',
        oldIndex: 0,
        items: [
          { kind: 'keep', oldItem: 1 },
          { kind: 'keep', oldItem: 0 },
        ],
      },
    ]);
    expect(next).toBe('5. six\n6. five\n');
  });

  it('new list item gets the list marker', () => {
    const text = '+ a\n+ b\n';
    const next = spliceMarkdown(text, splitMarkdown(text), [
      {
        kind: 'list',
        oldIndex: 0,
        items: [
          { kind: 'keep', oldItem: 0 },
          { kind: 'new', content: 'new' },
          { kind: 'keep', oldItem: 1 },
        ],
      },
    ]);
    expect(next).toBe('+ a\n+ new\n+ b\n');
  });
});

it('new block joins with the dominant EOL', () => {
  const text = 'first\r\n\r\nlast\r\n';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      { kind: 'keep', oldIndex: 0 },
      { kind: 'new', source: 'new\nline' },
      { kind: 'keep', oldIndex: 1 },
    ]),
  ).toBe('first\r\n\r\nnew\r\nline\r\n\r\nlast\r\n');
});

it('frontmatter kept byte-exact when a later block changes', () => {
  const frontmatter = "---\r\ntitle: 'Draft'  \r\n---";
  const kept = `\uFEFF${frontmatter}\r\n  \r\n\r\n<!-- keep -->`;
  const text = `${kept}\r\n\r\nold\r\n`;
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      { kind: 'keep', oldIndex: 0 },
      { kind: 'keep', oldIndex: 1 },
      { kind: 'new', source: 'updated', replaces: 2 },
    ]),
  ).toBe(`${kept}\r\n\r\nupdated\r\n`);
});

it('replacing a ~~~ fence with same-language content keeps the ~~~ opener and closer', () => {
  const text = '~~~~ js example\nold()\n~~~~~  \n';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      { kind: 'new', source: '```js\nupdated()\n```\n', replaces: 0 },
    ]),
  ).toBe('~~~~ js example\nupdated()\n~~~~~  \n');
});

it('new item in an ordered 1) list uses its delimiter and indents the continuation', () => {
  const text = '1) a\n2) b\n';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      {
        kind: 'list',
        oldIndex: 0,
        items: [
          { kind: 'keep', oldItem: 0 },
          { kind: 'new', content: 'new\ncontinuation' },
          { kind: 'keep', oldItem: 1 },
        ],
      },
    ]),
  ).toBe('1) a\n2) new\n   continuation\n3) b\n');
});

it('deleting every block keeps the surrounding bytes', () => {
  const text = '\n\nfirst\n\nlast\n';
  expect(spliceMarkdown(text, splitMarkdown(text), [])).toBe('\n\n\n');
});

it('empty text with no items is a no-op', () => {
  expect(spliceMarkdown('', [], [])).toBe('');
  const whitespace = '\uFEFF  \r\n';
  expect(spliceMarkdown(whitespace, splitMarkdown(whitespace), [])).toBe(whitespace);
});

it('keeping every list item in order keeps the original numbering and gap', () => {
  const text = '05) first\r\n \r\n12) second\r\n';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      {
        kind: 'list',
        oldIndex: 0,
        items: [
          { kind: 'keep', oldItem: 0 },
          { kind: 'keep', oldItem: 1 },
        ],
      },
    ]),
  ).toBe(text);
});

it('keeps the paragraph-to-list gap when every list item stays in place', () => {
  const text = 'Para\n- a\n- b\n\nZ\n';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      { kind: 'keep', oldIndex: 0 },
      {
        kind: 'list',
        oldIndex: 1,
        items: [
          { kind: 'keep', oldItem: 0 },
          { kind: 'keep', oldItem: 1 },
        ],
      },
      { kind: 'keep', oldIndex: 2 },
    ]),
  ).toBe(text);
});

it('keeps three blank lines before a list whose items move', () => {
  const text = 'Para\n\n\n\n- a\n- b\n';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      { kind: 'keep', oldIndex: 0 },
      {
        kind: 'list',
        oldIndex: 1,
        items: [
          { kind: 'keep', oldItem: 1 },
          { kind: 'keep', oldItem: 0 },
        ],
      },
    ]),
  ).toBe('Para\n\n\n\n- b\n- a\n');
});

it('copies the gaps around a block replaced in its original slot', () => {
  const text = 'A\n\n\nB\n\nC\n';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      { kind: 'keep', oldIndex: 0 },
      { kind: 'new', source: 'X', replaces: 1 },
      { kind: 'keep', oldIndex: 2 },
    ]),
  ).toBe('A\n\n\nX\n\nC\n');
});

it('copies the unusual gap after a block replaced in its original slot', () => {
  const text = 'A\n\nB\n\n\nC\n';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      { kind: 'keep', oldIndex: 0 },
      { kind: 'new', source: 'X', replaces: 1 },
      { kind: 'keep', oldIndex: 2 },
    ]),
  ).toBe('A\n\nX\n\n\nC\n');
});

it('a new first item in a loose list joins loosely', () => {
  const text = '- a\n\n- b\n- c\n';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      {
        kind: 'list',
        oldIndex: 0,
        items: [
          { kind: 'new', content: 'x' },
          { kind: 'keep', oldItem: 0 },
          { kind: 'keep', oldItem: 1 },
          { kind: 'keep', oldItem: 2 },
        ],
      },
    ]),
  ).toBe('- x\n\n- a\n\n- b\n- c\n');
});

it('indents continuations when an ordered marker grows', () => {
  const text = '8. a\n9. b\n   - sub\n10. c\n';
  const next = spliceMarkdown(text, splitMarkdown(text), [
    {
      kind: 'list',
      oldIndex: 0,
      items: [
        { kind: 'keep', oldItem: 0 },
        { kind: 'keep', oldItem: 2 },
        { kind: 'keep', oldItem: 1 },
      ],
    },
  ]);
  expect(next).toBe('8. a\n9. c\n10. b\n    - sub\n');
  expect(splitMarkdown(next).map(({ kind }) => kind)).toEqual(['list']);
});

it('outdents continuations when an ordered marker shrinks', () => {
  const text = '9. a\n10. b\n    - sub\n';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      {
        kind: 'list',
        oldIndex: 0,
        items: [
          { kind: 'keep', oldItem: 1 },
          { kind: 'keep', oldItem: 0 },
        ],
      },
    ]),
  ).toBe('9. b\n   - sub\n10. a\n');
});

it('uses loose spacing when inserting between loose list items', () => {
  const text = '- a\n\n- b\n';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      {
        kind: 'list',
        oldIndex: 0,
        items: [
          { kind: 'keep', oldItem: 0 },
          { kind: 'new', content: 'x' },
          { kind: 'keep', oldItem: 1 },
        ],
      },
    ]),
  ).toBe('- a\n\n- x\n\n- b\n');
});

it('copies a kept list gap and uses the local spacing for a new join', () => {
  const text = '- a\n\n- b\n- c\n';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      {
        kind: 'list',
        oldIndex: 0,
        items: [
          { kind: 'keep', oldItem: 0 },
          { kind: 'keep', oldItem: 1 },
          { kind: 'new', content: 'x' },
        ],
      },
    ]),
  ).toBe('- a\n\n- b\n- x\n');
});

it('omits empty list edits and their joins', () => {
  const text = 'a\n\n- x\n\nb\n';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      { kind: 'keep', oldIndex: 0 },
      { kind: 'list', oldIndex: 1, items: [] },
      { kind: 'keep', oldIndex: 2 },
    ]),
  ).toBe('a\n\nb\n');
});

it('leaves blank continuation lines in new list items unindented', () => {
  const text = '- a';
  expect(
    spliceMarkdown(text, splitMarkdown(text), [
      { kind: 'list', oldIndex: 0, items: [{ kind: 'new', content: 'p1\n\np2' }] },
    ]),
  ).toBe('- p1\n\n  p2');
});
