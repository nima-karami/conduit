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
  if (options.footnote) {
    components.p = ({ children }) => children;
    components.a = ({ children, href }) =>
      href?.startsWith('#user-content-fn-') || href?.startsWith('#user-content-fnref-')
        ? null
        : createElement('a', { href }, children);
    components.h2 = () => null;
    components.li = ({ children }) =>
      createElement(
        'li',
        { id: `markdown-editor-footnote-${options.footnote}`, value: Number(options.footnote) },
        children,
      );
    components.sup = () => null;
  }
  return createElement(ReactMarkdown, { remarkPlugins, rehypePlugins, components }, source);
}
