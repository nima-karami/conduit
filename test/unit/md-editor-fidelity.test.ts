// @vitest-environment jsdom
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createTimer } from '@milkdown/kit/ctx';
import { undo } from '@milkdown/kit/prose/history';
import { AllSelection, TextSelection } from '@milkdown/kit/prose/state';
import { EditorView } from '@milkdown/kit/prose/view';
import { act, createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { splitMarkdown } from '../../src/md-blocks';
import { type MdSpliceItem, spliceMarkdown } from '../../src/md-splice';
import { fixtureVariants } from '../../tools/md-fixture-variants.mjs';
import {
  MarkdownEditor,
  type MarkdownEditorHandle,
} from '../../webview/components/markdown-editor';
import * as emitter from '../../webview/md-editor-emit';

vi.mock('../../webview/components/mermaid-diagram', () => ({
  MermaidDiagram: () => null,
}));

const fixture = readFileSync(
  path.join(__dirname, '../fixtures/markdown/all-constructs.md'),
  'utf8',
);
let root: Root | undefined;
let host: HTMLDivElement | undefined;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, createTimer('default').timeout));
  await new Promise((resolve) => setImmediate(resolve));
});

async function mount(text: string) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const ref = createRef<MarkdownEditorHandle>();
  const onText = vi.fn<(next: string) => void>();
  const onRefused = vi.fn();
  const split = vi.spyOn(emitter, 'emitMarkdown');
  const setProps = vi.spyOn(EditorView.prototype, 'setProps');
  await act(async () => {
    root?.render(
      createElement(MarkdownEditor, {
        ref,
        text,
        readOnly: false,
        path: '/tmp/doc.md',
        onText,
        onRefused,
        onLinkActivate: vi.fn(),
        onDocChanged: vi.fn(),
      }),
    );
  });
  for (let i = 0; i < 50 && !ref.current?.contentDom(); i += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
  const dom = ref.current?.contentDom();
  const mountedView = setProps.mock.contexts.find(
    (candidate): candidate is EditorView =>
      candidate instanceof EditorView && candidate.dom === dom,
  );
  setProps.mockRestore();
  if (!mountedView) throw new Error('Markdown editor did not mount');
  const view = mountedView;
  function kindCheck() {
    for (const result of split.mock.results) {
      if (result.type === 'return' && result.value && 'base' in result.value) {
        expect(result.value.base.blocks).toEqual(splitMarkdown(result.value.base.text));
      }
    }
  }
  function result() {
    kindCheck();
    return onText.mock.lastCall?.[0];
  }
  async function select(pos: number) {
    await act(async () =>
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos))),
    );
  }
  async function key(key: string, modifiers: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
      ...modifiers,
    });
    await act(async () => {
      view.someProp('handleKeyDown', (handler) => handler(view, event));
    });
  }
  return { view, dom, onText, onRefused, select, key, result, kindCheck };
}

it('open fixture and variants emits nothing', async () => {
  for (const text of Object.values(fixtureVariants(fixture))) {
    const editor = await mount(text);
    expect(editor.onText).not.toHaveBeenCalled();
    expect(editor.onRefused).not.toHaveBeenCalled();
    expect(editor.dom?.firstElementChild?.getAttribute('data-source-line')).toBe('1');
    await act(async () => root?.unmount());
    root = undefined;
    host?.remove();
  }
});

it('typing in paragraph 2 changes only its lines', async () => {
  const source = '\uFEFF_first_\r\n\r\n\r\nsecond\r\n\r\n<!--  keep  -->\r\n';
  const editor = await mount(source);
  const pos = editor.view.state.doc.child(0).nodeSize + 1;
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('edited ', pos)));
  expect(editor.result()).toBe(source.replace('second', 'edited second'));
});

it('Mod-Shift-ArrowUp diff only reorders', async () => {
  const editor = await mount('_first_\n\n__second__\n\nthird\n');
  await editor.select(editor.view.state.doc.child(0).nodeSize + 1);
  await editor.key('ArrowUp', { ctrlKey: true, shiftKey: true });
  expect(editor.result()).toBe('__second__\n\n_first_\n\nthird\n');
});

it('list item move keeps markers', async () => {
  const editor = await mount('* _first_\n* __second__\n');
  const pos = editor.view.state.doc.child(0).child(0).nodeSize + 3;
  await editor.select(pos);
  await editor.key('ArrowUp', { ctrlKey: true, shiftKey: true });
  expect(editor.result()).toBe('* __second__\n* _first_\n');
  await act(async () => expect(undo(editor.view.state, editor.view.dispatch)).toBe(true));
  expect(editor.result()).toBe('* _first_\n* __second__\n');
});

it('typing "# x" mid-paragraph saves escaped and reopens as text', async () => {
  const editor = await mount('before\nafter');
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('# x ', 8)));
  expect(editor.result()).toBe('before\n\\# x after');
  expect(editor.view.state.doc.firstChild?.type.name).toBe('paragraph');
});

it('--- at top writes ***', async () => {
  const editor = await mount('body\n');
  const rule = editor.view.state.schema.nodes.hr.create();
  await act(async () => editor.view.dispatch(editor.view.state.tr.insert(0, rule)));
  expect(editor.result()).toBe('***\n\nbody\n');
});

it('hard break writes backslash', async () => {
  const editor = await mount('one two');
  await editor.select(5);
  await editor.key('Enter', { shiftKey: true });
  expect(editor.result()).toBe(['one ' + '\\', 'two'].join('\n'));
});

it('undo to original emits the original text', async () => {
  const editor = await mount('_first_\n\nbody\n');
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('!', 4)));
  expect(editor.result()).toBe('*fir!st*\n\nbody\n');
  await act(async () => expect(undo(editor.view.state, editor.view.dispatch)).toBe(true));
  expect(editor.result()).toBe('_first_\n\nbody\n');
});

it('refusal emits nothing and calls onRefused', async () => {
  const editor = await mount('Paragraph');
  const node = editor.view.state.schema.nodes.md_raw_block.create({ value: 'plain paragraph' });
  await act(async () =>
    editor.view.dispatch(
      editor.view.state.tr.replaceWith(0, editor.view.state.doc.content.size, node),
    ),
  );
  expect(editor.onText).not.toHaveBeenCalled();
  expect(editor.onRefused).toHaveBeenCalledWith('parse-back mismatch');
});

it('Enter twice writes no <br />', async () => {
  const editor = await mount('beforeafter');
  await editor.select(7);
  await editor.key('Enter');
  await editor.key('Enter');
  expect(editor.result()).toBe('before\n\nafter');
});

it('reference link in an edited paragraph keeps its [text][ref] source', async () => {
  const editor = await mount('A [text][ref].\n\n[ref]: https://example.com\n');
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('Edited ', 1)));
  expect(editor.result()).toBe('Edited A [text][ref].\n\n[ref]: https://example.com\n');
});

it('checks a new closing delimiter against the opening document line', async () => {
  const original = '---\n\none\n\ntwo\n\nthree\n\nx---\n\nlast\n';
  const editor = await mount(original);
  let from = 0;
  for (let index = 0; index < 4; index += 1) from += editor.view.state.doc.child(index).nodeSize;
  await act(async () =>
    editor.view.dispatch(
      editor.view.state.tr.replaceWith(
        from,
        from + editor.view.state.doc.child(4).nodeSize,
        editor.view.state.schema.nodes.hr.create(),
      ),
    ),
  );
  expect(editor.onText).not.toHaveBeenCalled();
  expect(editor.onRefused).toHaveBeenCalledWith('parse-back mismatch');
});

it('matches whole-document verdicts over 500 seeded fixture edits', () => {
  const blocks = splitMarkdown(fixture);
  const kinds = blocks.map(({ kind }) => kind);
  let seed = 1234567;
  function choose(limit: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % limit;
  }
  const insertions = ['x', '', '```', '- ', '> ', '\n\n', '\n---\n'];
  for (let sample = 0; sample < 500; sample += 1) {
    const removeDelimiter = sample % 20 === 0;
    const index = removeDelimiter ? 0 : choose(blocks.length);
    const block = blocks[index];
    const at = choose(block.source.length);
    const insertion = insertions[choose(insertions.length)];
    const source = removeDelimiter
      ? block.source.replace(/^---[ \t]*(?:\r?\n|$)/m, '')
      : block.source.slice(0, at) + insertion + block.source.slice(at + (insertion ? 0 : 1));
    const items: MdSpliceItem[] = blocks.map(({ index: oldIndex }) =>
      oldIndex === index ? { kind: 'new', source, replaces: oldIndex } : { kind: 'keep', oldIndex },
    );
    const next = spliceMarkdown(fixture, blocks, items);
    const full = splitMarkdown(next);
    const expected =
      full.length === kinds.length && full.every((block, i) => block.kind === kinds[i]);
    const assembled = emitter.validateMarkdownWindows(
      { text: fixture, blocks },
      next,
      items,
      kinds,
    );
    expect(Boolean(assembled), `edit ${sample} in block ${index}`).toBe(expected);
    if (assembled) expect(assembled).toEqual(full);
  }
});

it('emits 50 CHANGELOG edits with median below 16 ms', async () => {
  const text = readFileSync(path.join(__dirname, '../../CHANGELOG.md'), 'utf8');
  const editor = await mount(text);
  const pos = editor.view.state.doc.child(0).nodeSize + 2;
  const times: number[] = [];
  for (let i = 0; i < 50; i += 1) {
    await act(async () => {
      const tr = editor.view.state.tr.insertText('x', pos + i);
      const start = performance.now();
      editor.view.dispatch(tr);
      times.push(performance.now() - start);
    });
  }
  expect(editor.onText).toHaveBeenCalledTimes(50);
  expect(editor.onRefused).not.toHaveBeenCalled();
  const sorted = times.sort((a, b) => a - b);
  const median = (sorted[24] + sorted[25]) / 2;
  const report = `CHANGELOG Markdown emit: median ${median.toFixed(2)} ms, p95 ${sorted[47].toFixed(2)} ms`;
  console.log(report);
  const evidence = process.env.CONDUIT_MD_LATENCY_EVIDENCE;
  if (evidence) writeFileSync(evidence, `${report}\n`);
  expect(median).toBeLessThan(16);
  editor.kindCheck();
}, 30000);

it('block shortcuts select, duplicate, strike, toggle and leave the content', async () => {
  const editor = await mount('one\n\ntwo\n\n- [ ] task');
  await editor.select(2);
  await editor.key('a', { ctrlKey: true });
  expect(editor.view.state.selection.from).toBe(1);
  expect(editor.view.state.selection.to).toBe(4);
  await editor.key('a', { ctrlKey: true });
  expect(editor.view.state.selection).toBeInstanceOf(AllSelection);
  await editor.select(2);
  await editor.key('d', { ctrlKey: true });
  expect(editor.result()).toBe('one\n\none\n\ntwo\n\n- [ ] task');
  await editor.select(2);
  await editor.key('a', { ctrlKey: true });
  await editor.key('S', { ctrlKey: true, shiftKey: true });
  expect(editor.result()).toBe('~~one~~\n\none\n\ntwo\n\n- [ ] task');
  const end = TextSelection.atEnd(editor.view.state.doc);
  await editor.select(end.from);
  await editor.key('Enter', { ctrlKey: true });
  expect(editor.result()).toBe('~~one~~\n\none\n\ntwo\n\n- [x] task');
  editor.view.focus();
  await editor.key('Escape');
  expect(document.activeElement).toBe(editor.dom?.closest('.markdown-editor__surface'));
});

it('does not apply shortcuts or input rules during IME composition', async () => {
  const editor = await mount('\\#');
  expect(editor.view.state.doc.firstChild?.type.name).toBe('paragraph');
  vi.spyOn(editor.view, 'composing', 'get').mockReturnValue(true);
  await editor.select(2);
  await editor.key('d', { ctrlKey: true });
  let transformed = false;
  await act(async () => {
    transformed = Boolean(
      editor.view.someProp('handleTextInput', (handler) =>
        handler(editor.view, 2, 2, ' ', () => editor.view.state.tr.insertText(' ')),
      ),
    );
  });
  expect(transformed).toBe(false);
  expect(editor.view.state.doc.childCount).toBe(1);
  expect(editor.onText).not.toHaveBeenCalled();
});
