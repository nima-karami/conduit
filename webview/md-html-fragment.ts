import type { Element, Root } from 'hast';
import { createElement, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import { MarkdownImage } from './components/markdown-image';
import { MARKDOWN_SAFETY_PLUGINS } from './markdown-safety';
import { remarkMathPlugin } from './md-math';

const remarkPlugins = [remarkGfm, remarkMathPlugin];
const rehypePlugins = [...MARKDOWN_SAFETY_PLUGINS, rehypeKatex];

export function mdHtmlFragment(
  source: string,
  path: string,
  options: { inline?: boolean; footnote?: string } = {},
): ReactNode {
  const components: Components = {
    img: ({ node: _node, ...props }) => createElement(MarkdownImage, { ...props, docPath: path }),
  };
  if (options.inline) components.p = ({ children }) => children;
  const note = options.footnote;
  return createElement(
    ReactMarkdown,
    {
      remarkPlugins,
      rehypePlugins: note
        ? [...rehypePlugins, () => (tree: Root) => footnoteMarkup(tree, note)]
        : rehypePlugins,
      components,
    },
    source,
  );
}

function footnoteMarkup(tree: Root, note: string) {
  const section = tree.children.find(
    (node): node is Element =>
      node.type === 'element' && node.tagName === 'section' && 'dataFootnotes' in node.properties,
  );
  if (!section) return;
  // The editor preserves whitespace, so Markdown's formatting newlines become blank lines here.
  const removeFormattingLines = (element: Element) => {
    element.children = element.children.filter(
      (node) => node.type !== 'text' || !node.value.includes('\n') || node.value.trim() !== '',
    );
  };
  tree.children = [section];
  section.children = section.children.filter(
    (node) =>
      node.type !== 'element' ||
      node.tagName !== 'h2' ||
      node.properties.id !== 'user-content-footnote-label',
  );
  const list = section.children.find(
    (node): node is Element => node.type === 'element' && node.tagName === 'ol',
  );
  const item = list?.children.find(
    (node): node is Element => node.type === 'element' && node.tagName === 'li',
  );
  if (!list || !item) return;
  removeFormattingLines(section);
  removeFormattingLines(list);
  removeFormattingLines(item);
  item.properties.id = `markdown-editor-footnote-${note}`;
  item.properties.value = note;
  function rewriteBackrefs(node: Element) {
    const href = node.properties.href;
    const backref = typeof href === 'string' && /^#user-content-fnref-note(-[0-9]+)?$/.exec(href);
    if (node.tagName === 'a' && 'dataFootnoteBackref' in node.properties && backref) {
      const target = `#markdown-editor-footnote-ref-${note}${backref[1] ?? ''}`;
      node.properties.href = target;
      node.properties.dataMdHref = target;
    }
    for (const child of node.children) {
      if (child.type === 'element') rewriteBackrefs(child);
    }
  }
  rewriteBackrefs(item);
}

export function mdMathFragment(value: string, display: boolean): ReactNode {
  return createElement(ReactMarkdown, {
    rehypePlugins: [
      () => (tree: Root) => {
        tree.children = [
          {
            type: 'element',
            tagName: 'code',
            properties: { className: [display ? 'math-display' : 'math-inline'] },
            children: [{ type: 'text', value }],
          },
        ];
      },
      ...rehypePlugins,
    ],
  });
}
