// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { openMarkdownHref } from '../../webview/components/markdown-viewer';

vi.mock('../../webview/components/code-viewer', () => ({ CodeViewer: () => null }));
vi.mock('../../webview/components/mermaid-diagram', () => ({
  MermaidDiagram: () => null,
  isMermaidCodeBlock: () => false,
}));
vi.mock('monaco-editor', () => ({ editor: { onDidCreateModel: () => ({ dispose() {} }) } }));
vi.mock('../../webview/file-saves', () => ({}));
vi.mock('../../webview/file-model', () => ({ ensureFileModel: vi.fn() }));
vi.mock('../../webview/project-index', () => ({}));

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
