// @vitest-environment jsdom

import type { FileContentDTO } from '@conduit/workspace/protocol';
import { EditorView } from '@milkdown/kit/prose/view';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { onAgentLink } from '../bridge';
import { requestDocFocus } from '../editor/focus-targets';
import { SettingsProvider } from '../settings/settings';
import { MarkdownViewer, openMarkdownHref } from './markdown-viewer';
import { MD_EDIT_COPY } from './md-edit-copy';

vi.mock('../editor/code-viewer', () => ({ CodeViewer: () => null }));
vi.mock('../diagrams/mermaid-diagram', () => ({
  MermaidDiagram: () => null,
  isMermaidCodeBlock: () => false,
}));
vi.mock('monaco-editor', () => ({ editor: { onDidCreateModel: () => ({ dispose() {} }) } }));
vi.mock('../editor/file-saves', () => ({ useFileSaveStatus: () => ({ phase: 'clean' }) }));
vi.mock('../editor/file-model', () => {
  const model = {};
  return { ensureFileModel: () => model };
});
const { external } = vi.hoisted(() => ({
  external: { listener: undefined as ((text: string) => void) | undefined },
}));
vi.mock('./markdown-buffer', () => ({
  openMarkdownBuffer: (doc: FileContentDTO) => ({
    text: () => doc.content,
    sync: vi.fn(),
    trigger: vi.fn(),
    dispose: vi.fn(),
    onExternal: (cb: (text: string) => void) => {
      external.listener = cb;
      return () => {
        external.listener = undefined;
      };
    },
  }),
}));
vi.mock('../project-index', () => ({
  hasReveal: () => false,
  takeReveal: () => null,
  subscribeReveal: () => () => {},
}));
vi.mock('./md-find-bar', () => ({
  MdFindBar: ({ onQueryChange, onNext }: { onQueryChange(query: string): void; onNext(): void }) =>
    createElement(
      'div',
      null,
      createElement('button', { id: 'set-find', onClick: () => onQueryChange('needle') }),
      createElement('button', { id: 'next-find', onClick: onNext }),
    ),
}));

it('opens a middle-clicked file in a background tab and ignores unsupported links', () => {
  const open = vi.fn();
  openMarkdownHref(
    './target.md#heading',
    '/repo/source.md',
    open,
    new MouseEvent('auxclick', { button: 1 }),
  );
  expect(open).toHaveBeenCalledWith('/repo/target.md', 'background');
  openMarkdownHref('javascript:void(0)', '/repo/source.md', open, new MouseEvent('click'));
  expect(open).toHaveBeenCalledTimes(1);
});

it('offers a web link in a file to the shown agent first', () => {
  const take = vi.fn(() => true);
  const off = onAgentLink(take);
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  try {
    openMarkdownHref('http://localhost:5173/', '/repo/source.md', vi.fn(), new MouseEvent('click'));
    expect(take).toHaveBeenCalledExactlyOnceWith('http://localhost:5173/');
    expect(open).not.toHaveBeenCalled();
  } finally {
    off();
    open.mockRestore();
  }
});

const documentData: FileContentDTO = {
  path: '/repo/example.md',
  language: 'markdown',
  content: 'First needle.\n\nSecond needle.',
  binary: false,
  truncated: false,
};

async function withViewer(
  run: (host: HTMLElement, render: (doc: FileContentDTO) => Promise<void>) => Promise<void>,
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await run(host, (doc) =>
      act(async () =>
        root.render(createElement(SettingsProvider, null, createElement(MarkdownViewer, { doc }))),
      ),
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
}

it('scopes select all to a read-only Markdown editor and labels it as a textbox', async () => {
  await withViewer(async (host, render) => {
    await render({ ...documentData, readOnlyReason: 'mixed-eol' });
    const content = await vi.waitFor(() => {
      const element = host.querySelector<HTMLElement>('.markdown-editor__content');
      if (!element) throw new Error('Markdown did not mount');
      return element;
    });
    const event = new KeyboardEvent('keydown', {
      key: 'a',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    content.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    const selection = window.getSelection();
    expect(content.contains(selection?.anchorNode ?? null)).toBe(true);
    expect(content.getAttribute('role')).toBe('textbox');
    expect(content.getAttribute('aria-multiline')).toBe('true');
    expect(content.getAttribute('aria-label')).toBe('example.md');
  });
});

it('refreshes find highlights after content changes without scrolling, and scrolls for Next', async () => {
  const scroll = vi.fn();
  vi.stubGlobal('CSS', { highlights: new Map() });
  vi.stubGlobal(
    'Highlight',
    class Highlight extends Set<Range> {
      constructor(...ranges: Range[]) {
        super(ranges);
      }
    },
  );
  try {
    await withViewer(async (host, render) => {
      const doc = { ...documentData, path: '/repo/example.markdown' };
      await render(doc);
      const matches = host.querySelectorAll('.markdown p');
      for (const match of matches)
        Object.defineProperty(match, 'scrollIntoView', { value: scroll });
      await act(async () => {
        host.querySelector('.markdown')?.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'f',
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await act(async () => host.querySelector<HTMLButtonElement>('#set-find')?.click());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 160)));
      expect(scroll).toHaveBeenCalledTimes(1);
      await render({ ...doc, content: 'First needle updated.\n\nSecond needle.' });
      await act(async () => new Promise((resolve) => setTimeout(resolve, 160)));
      expect(scroll).toHaveBeenCalledTimes(1);
      await act(async () => host.querySelector<HTMLButtonElement>('#next-find')?.click());
      expect(scroll).toHaveBeenCalledTimes(2);
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('announces consecutive external reloads even when the announcement text repeats', async () => {
  await withViewer(async (host, render) => {
    await render(documentData);
    await act(async () => external.listener?.('First change'));
    const status = host.querySelector('[role=status]');
    expect(status?.textContent).toBe('Updated on disk');
    const first = status?.firstChild;
    await act(async () => external.listener?.('Second change'));
    expect(status?.textContent).toBe('Updated on disk');
    expect(status?.firstChild).not.toBe(first);
  });
});

it.each([
  ['editable', '.md', undefined, '.markdown-editor__content'],
  ['read-only', '.md', 'invalid-utf8', '.markdown-editor__content'],
  ['static', '.markdown', undefined, '.markdown'],
] as const)(
  'restores focus to the %s Markdown content root',
  async (_kind, extension, readOnlyReason, selector) => {
    const coords = vi
      .spyOn(EditorView.prototype, 'coordsAtPos')
      .mockReturnValue({ left: 0, right: 0, top: 0, bottom: 0 });
    try {
      await withViewer(async (host, render) => {
        const opener = document.createElement('button');
        host.append(opener);
        opener.focus();
        const path = `/repo/example${extension}`;
        requestDocFocus(`file:${path}`);
        await render({ ...documentData, path, ...(readOnlyReason ? { readOnlyReason } : {}) });
        const content = await vi.waitFor(() => {
          const element = host.querySelector<HTMLElement>(selector);
          if (!element) throw new Error('Markdown did not mount');
          return element;
        });
        expect(document.activeElement).toBe(content);
      });
    } finally {
      coords.mockRestore();
    }
  },
);

it.each([
  [
    'parse-back mismatch',
    "Couldn't save this change: Conduit can't write it to the file exactly as it shows.",
  ],
  [
    'block count mismatch at 7',
    "Couldn't save this change: Conduit couldn't match the edited block to its place in the file.",
  ],
])('uses plain language for the %s refusal', (reason, message) => {
  expect(MD_EDIT_COPY.refused(reason)).toBe(message);
});
