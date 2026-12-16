import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { splitMarkdown } from '../../src/md-blocks';
import { type MdSpliceItem, spliceMarkdown } from '../../src/md-splice';
import { fixtureVariants } from '../../tools/md-fixture-variants.mjs';

const FIXTURE = readFileSync(
  path.join(__dirname, '..', 'fixtures', 'markdown', 'all-constructs.md'),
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
