// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createTimer } from '@milkdown/kit/ctx';
import { undo } from '@milkdown/kit/prose/history';
import { TextSelection } from '@milkdown/kit/prose/state';
import { EditorView } from '@milkdown/kit/prose/view';
import { act, createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { fixtureVariants } from '../../../test/fixtures/markdown/md-fixture-variants.mjs';
import { post } from '../bridge';
import { runHistoryCommand } from '../menu-bridge';
import { MarkdownEditor, type MarkdownEditorHandle } from './markdown-editor';
import { splitMarkdown } from './md-blocks';
import { mdKindOf, mdTopLevelNodes } from './md-editor-schema';

import { resolveMdImage } from './md-links';

vi.mock('../bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../bridge')>()),
  post: vi.fn(),
  subscribe: vi.fn(() => () => {}),
}));

vi.mock('../diagrams/mermaid-diagram', () => ({
  MermaidDiagram: () => createElement('div', { className: 'markdown-editor__mermaid-stub' }),
}));

const fixture = readFileSync(
  path.join(__dirname, '../../../test/fixtures/markdown/all-constructs.md'),
  'utf8',
);
let host: HTMLDivElement | undefined;
let root: Root | undefined;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, createTimer('default').timeout));
  await new Promise((resolve) => setImmediate(resolve));
});

async function mount(text: string, readOnly = false, docPath = '/tmp/fixture.md') {
  const setProps = vi.spyOn(EditorView.prototype, 'setProps');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const ref = createRef<MarkdownEditorHandle>();
  const changed = vi.fn();
  const onLinkActivate = vi.fn();
  const onText = vi.fn<(text: string) => void>();
  const render = async (next: string, nextReadOnly: boolean) => {
    await act(async () => {
      root?.render(
        createElement(MarkdownEditor, {
          path: docPath,
          text: next,
          readOnly: nextReadOnly,
          ref,
          onText,
          onRefused: vi.fn(),
          onLinkActivate,
          onDocChanged: changed,
        }),
      );
    });
  };
  await render(text, readOnly);
  for (let i = 0; i < 50 && !ref.current?.contentDom(); i += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
  const dom = ref.current?.contentDom();
  const view = setProps.mock.contexts.find(
    (editor): editor is EditorView => editor instanceof EditorView && editor.dom === dom,
  );
  setProps.mockRestore();
  return { dom, view, changed, render, onLinkActivate, onText, ref };
}

it('fixture renders every construct per the DOM contract', async () => {
  const { dom, changed } = await mount(fixture);
  expect.soft(dom?.classList.contains('markdown')).toBe(true);
  expect.soft(dom?.querySelector('table')).toBeTruthy();
  expect.soft(dom?.querySelectorAll('input[type=checkbox]')).toHaveLength(2);
  expect.soft(dom?.querySelectorAll('input[type=checkbox]:checked')).toHaveLength(1);
  expect
    .soft(dom?.querySelector('.markdown-alert-note .markdown-alert-title')?.textContent)
    .toBe('Note');
  expect.soft(dom?.querySelector('.markdown-alert-warning')).toBeTruthy();
  expect.soft(dom?.querySelector('.katex')).toBeTruthy();
  expect.soft(dom?.querySelector('.markdown-frontmatter__key')?.textContent).toBe('title');
  expect
    .soft(Array.from(dom?.querySelectorAll('h1,h2,h3,h4,h5,h6') ?? [], (h) => h.id))
    .toEqual([
      'heading-one',
      'setext-heading',
      'heading-three',
      'heading-four',
      'heading-five',
      'heading-six',
    ]);
  expect.soft(dom?.querySelector('details summary')?.textContent).toBe('Raw HTML');
  expect.soft(dom?.querySelector('kbd')?.textContent).toBe('Ctrl');
  expect.soft(dom?.textContent).not.toMatch(/\[!NOTE\]|an html comment|\[ref\]: https/);
  expect
    .soft(dom?.querySelector('a[href="https://example.com/ref"]')?.textContent)
    .toBe('reference link');
  expect.soft(dom?.querySelector('.markdown-editor__mermaid-stub')).toBeTruthy();
  expect.soft(dom?.querySelector('.hljs-keyword')?.textContent).toBe('const');
  expect.soft(dom?.textContent).toContain('The footnote text.');
  expect.soft(changed).toHaveBeenCalled();
});

it('uses viewer markup for alerts, cells, Mermaid, display math and footnote backrefs', async () => {
  const { dom } = await mount(fixture, true);
  expect
    .soft(dom?.querySelector('.markdown-alert-note > p:last-child')?.textContent)
    .toBe('An alert note.');
  expect
    .soft(dom?.querySelector('.markdown-alert-warning > p:last-child')?.textContent)
    .toBe('An alert warning.');
  expect.soft(dom?.querySelectorAll('table td p, table th p')).toHaveLength(0);
  expect.soft(dom?.querySelector('pre > .markdown-editor__mermaid-stub')).toBeTruthy();
  expect.soft(dom?.querySelector('div.math.math-display > .katex-display')).toBeTruthy();
  const backref = dom?.querySelector('ol a[data-footnote-backref]');
  expect.soft(backref?.textContent ?? '').toContain('↩');
  const href = backref?.getAttribute('href');
  expect.soft(href && dom?.querySelector(href)?.textContent).toBe('1');
});

it('selects all in a read-only page in the editor itself, so a late write-back keeps it', async () => {
  const { view, ref } = await mount('# Title\n\nAlpha\n\nBeta\n', true);
  if (!view) throw new Error('Expected an editor view');
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
  ref.current?.selectAll();
  expect(view.state.selection.from).toBe(0);
  expect(view.state.selection.to).toBe(view.state.doc.content.size);
});

it.each(['C:/work/report.md', String.raw`C:\work\report.md`])(
  'resolves editor images like the rendered viewer for %s',
  async (docPath) => {
    const source = './out/chart.png';
    vi.mocked(post).mockClear();
    const { view } = await mount(`![the chart](${source})`, false, docPath);
    const image = view?.state.doc.firstChild?.firstChild;
    expect(image?.type.name).toBe('image');
    expect(image?.attrs.src).toBe(source);
    const expected = resolveMdImage(source, docPath);
    expect(expected.kind).toBe('local');
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'md:image', path: expected.resolvedPath }),
    );
  },
);

it('lets the Mermaid widget receive pointer input without selecting its editor atom', async () => {
  const { dom, view } = await mount('Heading\n\n```mermaid\ngraph TD; A-->B\n```');
  if (!view) throw new Error('Markdown editor did not mount');
  const diagram = dom?.querySelector('.markdown-editor__mermaid-stub');
  expect(diagram).toBeTruthy();
  const hitTest = vi.spyOn(view, 'posAtCoords').mockReturnValue(null);
  const event = new MouseEvent('mousedown', { bubbles: true, button: 0, cancelable: true });
  await act(async () => diagram?.dispatchEvent(event));
  expect(hitTest).not.toHaveBeenCalled();
  expect(event.defaultPrevented).toBe(false);
});

it('readOnly sets contenteditable=false', async () => {
  const { dom } = await mount('Read only', true);
  expect(dom?.getAttribute('contenteditable')).toBe('false');
});

it('inline $$x$$ renders KaTeX and the document loads', async () => {
  const { dom } = await mount('Text with $$x$$ inline.');
  expect(dom?.querySelector('.katex')).toBeTruthy();
  expect(dom?.textContent).toContain('Text with');
});

it('mdTopLevelNodes of the fixture has the expected kinds', async () => {
  const { view } = await mount(fixture);
  expect(view ? mdTopLevelNodes(view.state.doc).map(mdKindOf) : []).toEqual([
    'frontmatter',
    'prose',
    'prose',
    'prose',
    'prose',
    'prose',
    'prose',
    'prose',
    'list',
    'list',
    'list',
    'prose',
    'prose',
    'prose',
    'prose',
    'code',
    'code',
    'code',
    'diagram',
    'math',
    'raw',
    'raw',
    'prose',
    'prose',
    'prose',
    'raw',
    'raw',
  ]);
});

it('Enter twice in a paragraph leaves no <br /> node in the doc', async () => {
  const { view } = await mount('Editable paragraph.');
  expect(view).toBeDefined();
  if (!view) return;
  await act(async () => {
    const end = TextSelection.atEnd(view.state.doc);
    view.dispatch(view.state.tr.setSelection(end));
    for (let i = 0; i < 2; i += 1) {
      const key = new KeyboardEvent('keydown', { key: 'Enter' });
      expect(view.someProp('handleKeyDown', (handler) => handler(view, key))).toBeTruthy();
    }
  });
  expect(view.state.doc.childCount).toBe(3);
  expect(mdTopLevelNodes(view.state.doc)).toHaveLength(1);
  expect(view.state.doc.toString()).not.toContain('hardbreak');
});

it('reloads external text, updates editability and uses modified link gestures', async () => {
  const { dom, render, onLinkActivate, changed } = await mount('[Old](other.md)');
  await render('[New](file:///tmp/replacement.md)', true);
  expect(dom?.textContent).toBe('New');
  expect(dom?.getAttribute('contenteditable')).toBe('false');
  expect(changed).toHaveBeenCalledTimes(2);
  const link = dom?.querySelector('a');
  expect(link).toBeTruthy();
  link?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  expect(onLinkActivate).not.toHaveBeenCalled();
  const modified = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
  link?.dispatchEvent(modified);
  expect(onLinkActivate).toHaveBeenLastCalledWith('file:///tmp/replacement.md', modified);
  const middle = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
  link?.dispatchEvent(middle);
  expect(onLinkActivate).toHaveBeenLastCalledWith('file:///tmp/replacement.md', middle);
});

it('toggles a task checkbox through a document transaction', async () => {
  const { dom, view } = await mount('- [ ] task');
  const checkbox = dom?.querySelector<HTMLInputElement>('input[type=checkbox]');
  expect(checkbox?.checked).toBe(false);
  await act(async () => checkbox?.click());
  expect(view?.state.doc.firstChild?.firstChild?.attrs.checked).toBe(true);
  expect(checkbox?.checked).toBe(true);
});

it('preserves the exact raw block slices after a BOM', async () => {
  const text = fixtureVariants(fixture).bom;
  const { view } = await mount(text);
  const raw = view
    ? mdTopLevelNodes(view.state.doc).filter((node) => mdKindOf(node) === 'raw')
    : [];
  expect(raw.map((node) => node.attrs.value)).toEqual(
    splitMarkdown(text)
      .filter((block) => block.kind === 'raw')
      .map((block) => block.source),
  );
});

it('hostile markdown renders sanitized', async () => {
  const { dom } = await mount(
    [
      '[x](javascript:alert(1)) and [ref][unsafe], with inline <img src=x onerror=alert(1)>',
      '<img src=x onerror=alert(1)>',
      '<script>alert(1)</script>',
      '<a href="javascript:x">link</a>',
      '[unsafe]: javascript:x',
      'Footnote[^note].',
      '[^note]: <img src=x onerror=alert(1)> <iframe src="about:blank"></iframe>',
      '$$\\href{javascript:x}{y}$$',
      '<details><summary onclick=x>summary</summary></details>',
    ].join('\n\n'),
  );
  expect(dom?.textContent).toContain('summary');
  expect(dom?.querySelector('script, iframe')).toBeNull();
  for (const element of dom?.querySelectorAll('*') ?? []) {
    expect(element.getAttributeNames().some((name) => /^on/i.test(name))).toBe(false);
    expect(element.getAttribute('href') ?? '').not.toMatch(/^javascript:/i);
  }
});

it('plain click on a footnote reference scrolls to the definition', async () => {
  const { dom, onLinkActivate } = await mount('Footnote[^a].\n\n[^a]: note');
  const target = dom?.querySelector<HTMLElement>('#markdown-editor-footnote-1');
  expect(target).toBeTruthy();
  const scrollIntoView = vi.fn();
  if (target) target.scrollIntoView = scrollIntoView;
  dom?.querySelector<HTMLElement>('sup a')?.click();
  expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
  expect(onLinkActivate).not.toHaveBeenCalled();
});

it('modified click on a footnote back-reference activates the rewritten target', async () => {
  const { dom, onLinkActivate } = await mount('Footnote[^a].\n\n[^a]: note');
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
  const backref = dom?.querySelector('a[data-footnote-backref]');
  expect(backref?.getAttribute('data-md-href')).toBe('#markdown-editor-footnote-ref-1');
  backref?.setAttribute('href', '#fallback');
  backref?.dispatchEvent(event);
  expect(onLinkActivate).toHaveBeenCalledWith('#markdown-editor-footnote-ref-1', event);
});

it('starts a footnote item with its paragraph so the marker shares the text line', async () => {
  const { dom } = await mount('Footnote[^a].\n\n[^a]: Definition.');
  const section = dom?.querySelector('section[data-footnotes]');
  const item = section?.querySelector('ol > li');
  expect(section?.firstChild).toBe(section?.querySelector('ol'));
  expect(item?.firstChild).toBe(item?.querySelector(':scope > p'));
  expect(item?.firstChild?.textContent).toContain('Definition.');
});

it('footnote rendering keeps nested list items and user superscripts', async () => {
  const { dom } = await mount('Footnote[^a].\n\n[^a]: first <sup>user</sup>\n\n    - one');
  expect.soft(dom?.querySelectorAll('[id^="markdown-editor-footnote-"]:not(a)')).toHaveLength(1);
  expect.soft(dom?.querySelector('section ol > li ul li')?.id).toBe('');
  expect.soft(dom?.querySelector('section sup')?.textContent).toBe('user');
});

it('echoed emitted text keeps the editor undo history', async () => {
  const { view, onText, render } = await mount('First');
  expect(view).toBeDefined();
  if (!view) return;
  await act(async () => view.dispatch(view.state.tr.insertText('!', 6)));
  expect(onText).toHaveBeenCalledWith('First!');
  await render('First!', false);
  await act(async () => expect(undo(view.state, view.dispatch)).toBe(true));
  expect(onText).toHaveBeenLastCalledWith('First');
});

it('routes menu undo and redo through task history, even when it is empty', async () => {
  const { dom, view } = await mount('- [ ] task');
  if (!dom || !view) throw new Error('editor did not mount');
  // jsdom has no layout for ProseMirror to scroll to after undo.
  view.setProps({ handleScrollToSelection: () => true });
  const explorer = vi.fn();
  const native = vi.fn();
  Object.defineProperty(dom, 'isContentEditable', { value: true });
  Object.defineProperty(document, 'execCommand', { configurable: true, value: native });
  try {
    const run = (command: 'undo' | 'redo') =>
      act(async () =>
        runHistoryCommand(command, { focused: document.activeElement, editors: [], explorer }),
      );
    const checked = () => view.state.doc.firstChild?.firstChild?.attrs.checked;
    await act(async () => dom.querySelector<HTMLInputElement>('input[type=checkbox]')?.click());
    expect(checked()).toBe(true);
    expect(document.activeElement).toBe(dom);
    await run('undo');
    expect(checked()).toBe(false);
    dom.querySelector<HTMLInputElement>('input[type=checkbox]')?.focus();
    expect(document.activeElement?.tagName).toBe('INPUT');
    const undoKey = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.activeElement?.dispatchEvent(undoKey);
    expect(undoKey.defaultPrevented).toBe(true);
    await run('redo');
    expect(checked()).toBe(true);
    await run('redo');
    expect(explorer).not.toHaveBeenCalled();
    expect(native).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(document, 'execCommand');
  }
});

it('consumes Ctrl+Shift+Z even with no redo left for the editor', async () => {
  const { dom } = await mount('unchanged');
  if (!dom) throw new Error('editor did not mount');
  const event = new KeyboardEvent('keydown', {
    key: 'Z',
    code: 'KeyZ',
    ctrlKey: true,
    shiftKey: true,
    cancelable: true,
    bubbles: true,
  });
  dom.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
});

it('pastes nothing into a page that became read-only while the clipboard was read', async () => {
  const { render, onText, dom, ref } = await mount('kept');
  await render('kept', true);
  await act(async () => ref.current?.paste('added', '<p>added</p>'));
  expect(dom?.textContent).toBe('kept');
  expect(onText).not.toHaveBeenCalled();
});
