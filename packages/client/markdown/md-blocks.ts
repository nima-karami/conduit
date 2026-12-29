import type { Root, RootContent } from 'mdast';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { Node } from 'unist';
import { blockquoteAlertType } from './md-alert-marker';

/**
 * The top-level blocks of a markdown text as the rendered editor's top-level nodes see them, so a
 * save can copy every block the user did not touch byte for byte (spec 2026-12-16 §3; plan
 * docs/plans/2026-12-16-markdown-live-editing.plan.md, Contracts). The dialect is the viewer's:
 * remark-parse + gfm + frontmatter(yaml) + math with `singleDollarTextMath: false`.
 */
export type MdBlockKind = 'frontmatter' | 'prose' | 'list' | 'code' | 'diagram' | 'math' | 'raw';

/** One top-level item of a list block; offsets are into the whole text. */
export interface MdItem {
  start: number;
  end: number;
  source: string;
}

export interface MdBlock {
  index: number;
  kind: MdBlockKind;
  shape: string;
  lang: string | null;
  /** Offsets into the WHOLE text, frontmatter included. */
  start: number;
  end: number;
  source: string;
  /** Kind `list` only. */
  items: MdItem[] | null;
  /** Kind `list` only; false otherwise. */
  ordered: boolean;
}

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkFrontmatter, ['yaml'])
  .use(remarkMath, { singleDollarTextMath: false });

function kindOf(node: RootContent): MdBlockKind {
  switch (node.type) {
    case 'yaml':
      return 'frontmatter';
    case 'list':
      return 'list';
    case 'code':
      return node.lang === 'mermaid' ? 'diagram' : 'code';
    case 'math':
      return 'math';
    case 'definition':
    case 'footnoteDefinition':
    case 'html':
      return 'raw';
    default:
      return 'prose';
  }
}

function shapeOf(node: RootContent, source: string): string {
  if (node.type === 'heading') return `heading:${node.depth}`;
  if (node.type === 'list') return `list:${node.ordered === true}`;
  if (node.type === 'blockquote') {
    const alert = blockquoteAlertType(node, source);
    if (alert) return `alert:${alert}`;
  }
  return node.type;
}

export function splitMarkdown(text: string): MdBlock[] {
  return blocksOf(text, processor.parse(text));
}

/** The same from a tree that somebody else parsed out of `text`, in this dialect and not changed since. */
export function blocksOf(text: string, tree: Root): MdBlock[] {
  // Micromark drops the BOM before counting offsets.
  const bom = text.startsWith('\uFEFF') ? 1 : 0;
  const rangeOf = (node: Node): MdItem => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) {
      throw new Error('Missing Markdown source offsets');
    }
    return { start: start + bom, end: end + bom, source: text.slice(start + bom, end + bom) };
  };

  const source = bom ? text.slice(bom) : text;
  return tree.children.map((node, index) => ({
    ...rangeOf(node),
    index,
    kind: kindOf(node),
    shape: shapeOf(node, source),
    lang: node.type === 'code' ? (node.lang ?? null) : null,
    items: node.type === 'list' ? node.children.map(rangeOf) : null,
    ordered: node.type === 'list' && node.ordered === true,
  }));
}
