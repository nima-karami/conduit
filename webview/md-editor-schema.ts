import {
  commonmark,
  remarkInlineLinkPlugin,
  remarkPreserveEmptyLinePlugin,
  syncHeadingIdPlugin,
} from '@milkdown/kit/preset/commonmark';
import { gfm } from '@milkdown/kit/preset/gfm';
import type { Node as ProseNode } from '@milkdown/kit/prose/model';
import type { MarkdownNode } from '@milkdown/kit/transformer';
import { $nodeSchema, $remark } from '@milkdown/kit/utils';
import remarkFrontmatter from 'remark-frontmatter';
import remarkMath from 'remark-math';
import type { MdBlockKind } from '../src/md-blocks';
import { takeBlockquoteAlert } from './md-alerts';

const frontmatter = $remark('md-frontmatter', () => remarkFrontmatter, ['yaml']);
const math = $remark('md-math', () => remarkMath, { singleDollarTextMath: false });

function atom(name: string, markdownType: string, inline: boolean, serializeType = markdownType) {
  return $nodeSchema(name, () => ({
    atom: true,
    inline,
    group: inline ? 'inline' : 'block',
    attrs: {
      value: { default: '' },
      fragment: { default: '' },
      label: { default: '' },
      anchor: { default: '' },
      shape: { default: 'html' },
      reference: { default: '' },
    },
    toDOM: (node) => [
      inline ? 'span' : 'div',
      { 'data-md-node': name },
      node.attrs.label || node.attrs.value,
    ],
    parseMarkdown: {
      match: ({ type }) => type === markdownType,
      runner: (state, node, type) =>
        state.addNode(type, {
          value: node.value,
          fragment: node.fragment,
          label: node.label,
          anchor: node.anchor,
          shape: node.shape,
          reference: node.reference,
        }),
    },
    toMarkdown: {
      match: (node) => node.type.name === name,
      runner: (state, node) =>
        state.addNode(
          serializeType,
          undefined,
          node.attrs.value,
          name === 'md_mermaid' ? { lang: 'mermaid' } : undefined,
        ),
    },
  }));
}

export const mdRawBlock = atom('md_raw_block', 'md_raw_block', false, 'html');
export const mdRawInline = atom('md_raw_inline', 'md_raw_inline', true, 'html');
export const mdFrontmatter = atom('md_frontmatter', 'yaml', false);
export const mdMathBlock = atom('md_math_block', 'math', false);
export const mdMathInline = atom('md_math_inline', 'inlineMath', true);
export const mdMermaid = atom('md_mermaid', 'md_mermaid', false, 'code');
export const mdAlert = $nodeSchema('md_alert', () => ({
  group: 'block',
  content: 'block*',
  defining: true,
  attrs: { alertType: { default: 'note' }, marker: { default: '[!NOTE]' } },
  toDOM: (node) => ['div', { class: `markdown-alert markdown-alert-${node.attrs.alertType}` }, 0],
  parseMarkdown: {
    match: ({ type }) => type === 'md_alert',
    runner: (state, node, type) =>
      state
        .openNode(type, { alertType: node.alertType, marker: node.marker })
        .next(node.children)
        .closeNode(),
  },
  toMarkdown: {
    match: (node) => node.type.name === 'md_alert',
    runner: (state, node) => {
      state
        .openNode('blockquote')
        .openNode('paragraph')
        .addNode('text', undefined, node.attrs.marker);
      const first = node.firstChild;
      if (first?.type.name === 'paragraph') {
        state.addNode('text', undefined, '\n').next(first.content).closeNode();
        state.next(node.content.cut(first.nodeSize));
      } else {
        state.closeNode().next(node.content);
      }
      state.closeNode();
    },
  },
}));

function walk(node: MarkdownNode, visit: (node: MarkdownNode) => void) {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}

const htmlVoidTags = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

function inlineHtmlEnd(children: MarkdownNode[], start: number): number {
  const open = /^<([a-z][\w-]*)(?:\s|>)/i.exec(String(children[start].value ?? ''));
  const tag = open?.[1].toLowerCase();
  if (!tag || htmlVoidTags.has(tag) || String(children[start].value).endsWith('/>')) return start;
  let depth = 1;
  const opening = new RegExp(`^<${tag}(?:\\s|>)`, 'i');
  const closing = new RegExp(`^</${tag}\\s*>`, 'i');
  for (let i = start + 1; i < children.length; i += 1) {
    const node = children[i];
    if (node.type !== 'html') continue;
    const value = String(node.value ?? '');
    if (opening.test(value) && !value.endsWith('/>')) depth += 1;
    if (closing.test(value)) depth -= 1;
    if (depth === 0) return i;
  }
  return start;
}

const viewerDialect = $remark('md-viewer-dialect', () => () => (root, file) => {
  const definitions = new Map<string, MarkdownNode>();
  const footnotes = new Map<string, { number: number; count: number }>();
  const text = String(file.value).replace(/^\uFEFF/, '');
  const tree = root as MarkdownNode;

  function source(first: MarkdownNode, last = first) {
    const start = first.position?.start.offset;
    const end = last.position?.end.offset;
    return start === undefined || end === undefined
      ? String(first.value ?? '')
      : text.slice(start, end);
  }

  walk(tree, (node) => {
    if (node.type === 'definition' && !definitions.has(String(node.identifier))) {
      definitions.set(String(node.identifier), node);
    }
    if (node.type === 'footnoteReference') {
      const identifier = String(node.identifier);
      const note = footnotes.get(identifier) ?? { number: footnotes.size + 1, count: 0 };
      note.count += 1;
      footnotes.set(identifier, note);
      node.anchor = note.count === 1 ? String(note.number) : `${note.number}-${note.count}`;
    }
  });

  const referenceSuffix = [...definitions.values()].map((node) => source(node)).join('\n');

  function transform(parent: MarkdownNode) {
    const children = parent.children;
    if (!children) return;
    const inline = [
      'paragraph',
      'heading',
      'tableCell',
      'link',
      'emphasis',
      'strong',
      'delete',
    ].includes(parent.type);
    const result: MarkdownNode[] = [];
    for (let index = 0; index < children.length; index += 1) {
      const node = children[index];
      const value = String(node.value ?? '');
      const identifier = String(node.identifier ?? '');
      switch (node.type) {
        case 'html': {
          const end = inline ? inlineHtmlEnd(children, index) : index;
          const raw = source(node, children[end]);
          result.push({
            type: inline ? 'md_raw_inline' : 'md_raw_block',
            value: raw,
            fragment: !inline || end === index ? value : `${raw}\n\n${referenceSuffix}`,
            label:
              end === index
                ? ''
                : children
                    .slice(index + 1, end)
                    .map((child) => String(child.value ?? ''))
                    .join(''),
          });
          index = end;
          break;
        }
        case 'definition':
          result.push({
            type: 'md_raw_block',
            value: source(node),
            shape: 'definition',
            reference: identifier,
          });
          break;
        case 'footnoteDefinition': {
          const raw = source(node);
          const note = footnotes.get(identifier);
          result.push({
            type: 'md_raw_block',
            value: raw,
            shape: 'footnoteDefinition',
            fragment: !note
              ? ''
              : `${'[^note] '.repeat(note.count).trimEnd()}\n\n${raw.replace(/^\[\^[^\]]+\]/, '[^note]')}\n\n${referenceSuffix}`,
            label: note ? String(note.number) : '',
          });
          break;
        }
        case 'linkReference':
        case 'imageReference': {
          const raw = source(node);
          result.push({
            type: 'md_raw_inline',
            value: raw,
            reference: identifier,
            label:
              node.type === 'imageReference'
                ? ''
                : node.children?.map((child) => String(child.value ?? '')).join(''),
          });
          break;
        }
        case 'footnoteReference':
          result.push({
            type: 'md_raw_inline',
            value: source(node),
            label: String(footnotes.get(identifier)?.number ?? ''),
            anchor: node.anchor,
          });
          break;
        case 'code':
          result.push(node.lang === 'mermaid' ? { ...node, type: 'md_mermaid' } : node);
          break;
        default: {
          if (node.type === 'blockquote') {
            const alert = takeBlockquoteAlert(node, text);
            if (alert) {
              node.marker = alert.marker;
              node.alertType = alert.type;
              node.type = 'md_alert';
            }
          }
          transform(node);
          result.push(node);
        }
      }
    }
    parent.children = result;
  }

  transform(tree);
});

const removed = new Set([
  ...remarkInlineLinkPlugin,
  ...remarkPreserveEmptyLinePlugin,
  syncHeadingIdPlugin,
]);

export const markdownPreset = [
  ...frontmatter,
  ...math,
  ...viewerDialect,
  ...commonmark.filter((plugin) => !removed.has(plugin)),
  ...gfm,
  ...mdRawBlock,
  ...mdRawInline,
  ...mdFrontmatter,
  ...mdMathBlock,
  ...mdMathInline,
  ...mdMermaid,
  ...mdAlert,
];

export function mdKindOf(node: ProseNode): MdBlockKind {
  switch (node.type.name) {
    case 'md_frontmatter':
      return 'frontmatter';
    case 'bullet_list':
    case 'ordered_list':
      return 'list';
    case 'code_block':
      return 'code';
    case 'md_mermaid':
      return 'diagram';
    case 'md_math_block':
      return 'math';
    case 'md_raw_block':
      return 'raw';
    default:
      return 'prose';
  }
}

export function mdShapeOf(node: ProseNode): string {
  switch (node.type.name) {
    case 'heading':
      return `heading:${node.attrs.level}`;
    case 'bullet_list':
      return 'list:false';
    case 'ordered_list':
      return 'list:true';
    case 'md_alert':
      return `alert:${node.attrs.alertType}`;
    case 'hr':
      return 'thematicBreak';
    case 'md_raw_block':
      return String(node.attrs.shape);
    case 'code_block':
    case 'md_mermaid':
      return 'code';
    case 'md_math_block':
      return 'math';
    case 'md_frontmatter':
      return 'yaml';
    default:
      return node.type.name;
  }
}

export function mdTopLevelNodes(doc: ProseNode): ProseNode[] {
  const nodes: ProseNode[] = [];
  doc.forEach((node) => {
    if (node.type.name !== 'paragraph' || node.content.size !== 0) nodes.push(node);
  });
  return nodes;
}
