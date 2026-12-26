import {
  codeBlockSchema,
  imageSchema,
  listItemSchema,
  paragraphSchema,
} from '@milkdown/kit/preset/commonmark';
import type { Node as ProseNode } from '@milkdown/kit/prose/model';
import {
  Decoration,
  DecorationSet,
  type EditorView,
  type NodeView,
} from '@milkdown/kit/prose/view';
import { $view } from '@milkdown/kit/utils';
import { useNodeViewContext, useNodeViewFactory } from '@prosemirror-adapter/react';
import { createContext, useContext, useEffect, useState } from 'react';
import { defaultUrlTransform } from 'react-markdown';
import { highlightLine } from '../appearance/syntax-highlight';
import { MermaidDiagram } from '../diagrams/mermaid-diagram';
import { IconCheck, IconCopy } from '../icons';
import { pushToast } from '../overlays/toast-store';
import { MarkdownImage } from './markdown-image';
import { type AlertType, alertLabel } from './md-alerts';
import {
  mdFrontmatter,
  mdMathBlock,
  mdMathInline,
  mdMermaid,
  mdRawBlock,
  mdRawInline,
} from './md-editor-schema';
import { parseFrontmatter } from './md-frontmatter';
import { mdHtmlFragment, mdMathFragment } from './md-html-fragment';

export const MarkdownEditorPath = createContext('');

function RawFragment() {
  const { node, decorations } = useNodeViewContext();
  const path = useContext(MarkdownEditorPath);
  const fragment = String(node.attrs.fragment ?? '');
  if (node.isInline && node.attrs.reference) {
    const definition = decorations.find(
      (decoration) => typeof decoration.spec.definition === 'string',
    )?.spec.definition;
    const source = String(node.attrs.value);
    return typeof definition === 'string'
      ? mdHtmlFragment(`${source}\n\n${definition}`, path, { inline: true })
      : source;
  }
  if (node.attrs.footnote) {
    const footnote = decorations.find(
      (decoration) => typeof decoration.spec.note === 'string',
    )?.spec;
    const number = footnote?.note;
    if (node.isInline) {
      if (typeof number !== 'string') return String(node.attrs.value);
      return (
        <sup>
          <a
            id={`markdown-editor-footnote-ref-${footnote?.anchor}`}
            href={`#markdown-editor-footnote-${number}`}
          >
            {number}
          </a>
        </sup>
      );
    }
    return typeof number === 'string' && typeof footnote?.fragment === 'string'
      ? mdHtmlFragment(footnote.fragment, path, { footnote: number })
      : null;
  }
  return fragment ? mdHtmlFragment(fragment, path, { inline: node.isInline }) : null;
}

function Frontmatter() {
  const { node } = useNodeViewContext();
  const data = parseFrontmatter(String(node.attrs.value));
  if (data.length === 0) return null;
  const occurrences = new Map<string, number>();
  return (
    <div className="markdown-frontmatter">
      {data.map(([key, value]) => {
        const occurrence = (occurrences.get(key) ?? 0) + 1;
        occurrences.set(key, occurrence);
        return (
          <div className="markdown-frontmatter__row" key={`${key}:${occurrence}`}>
            <span className="markdown-frontmatter__key">{key}</span>
            <span className="markdown-frontmatter__val">{value}</span>
          </div>
        );
      })}
    </div>
  );
}

function MathView() {
  const { node } = useNodeViewContext();
  return mdMathFragment(String(node.attrs.value), node.isBlock);
}

function ImageView() {
  const { node } = useNodeViewContext();
  const docPath = useContext(MarkdownEditorPath);
  return (
    <MarkdownImage
      docPath={docPath}
      src={defaultUrlTransform(String(node.attrs.src))}
      alt={node.attrs.alt}
      title={node.attrs.title}
    />
  );
}

function MermaidView() {
  const { node } = useNodeViewContext();
  return (
    <pre>
      <MermaidDiagram source={String(node.attrs.value)} />
    </pre>
  );
}

function CopyButton() {
  const { node } = useNodeViewContext();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timeout = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timeout);
  }, [copied]);
  if (!navigator.clipboard) return null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(`${node.textContent}\n`);
      setCopied(true);
    } catch {
      pushToast({ message: 'Could not copy code', variant: 'error' });
    }
  }
  return (
    <button
      type="button"
      aria-label="Copy code block"
      title={copied ? 'Copied' : 'Copy'}
      className={`iconbtn iconbtn--sm markdown-code-copy-btn${copied ? ' copied' : ''}`}
      onClick={() => void copy()}
    >
      {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
    </button>
  );
}

function CodeView() {
  const { node, contentRef } = useNodeViewContext();
  const lang = String(node.attrs.language ?? '');
  return (
    <>
      <div contentEditable={false}>
        <CopyButton />
      </div>
      <pre
        data-language={lang || undefined}
        ref={(element) => {
          contentRef(element);
          const code = element?.firstElementChild;
          if (code) code.className = lang ? `hljs language-${lang}` : '';
        }}
      />
    </>
  );
}

function taskItem(node: ProseNode, view: EditorView, getPos: () => number | undefined): NodeView {
  const dom = document.createElement('li');
  const contentDOM = document.createElement('div');
  contentDOM.className = 'markdown-editor__list-body';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.dataset.markdownTask = '';
  checkbox.contentEditable = 'false';
  checkbox.setAttribute('aria-label', 'Task complete');
  let current = node;
  function paint() {
    const checked = current.attrs.checked;
    dom.classList.toggle('task-list-item', checked != null);
    dom.classList.toggle('markdown-editor__list-item--tight', !current.attrs.spread);
    if (checked == null) checkbox.remove();
    else if (!checkbox.parentNode) dom.prepend(checkbox);
    checkbox.checked = Boolean(checked);
    checkbox.disabled = !view.editable;
  }
  checkbox.addEventListener('mousedown', (event) => event.preventDefault());
  checkbox.addEventListener('change', () => {
    const pos = getPos();
    if (view.editable && pos !== undefined) {
      view.focus();
      view.dispatch(
        view.state.tr.setNodeMarkup(pos, undefined, {
          ...current.attrs,
          checked: checkbox.checked,
        }),
      );
    } else {
      paint();
    }
  });
  dom.append(contentDOM);
  paint();
  return {
    dom,
    contentDOM,
    update(next) {
      if (next.type !== node.type) return false;
      current = next;
      paint();
      return true;
    },
    stopEvent: (event) => event.target === checkbox,
    ignoreMutation: (mutation) => mutation.target === checkbox,
  };
}

function paragraphView(
  _node: ProseNode,
  view: EditorView,
  getPos: () => number | undefined,
): NodeView {
  const position = getPos();
  const parent = position === undefined ? undefined : view.state.doc.resolve(position).parent;
  // GFM needs a paragraph in its cell model for editing. In the DOM a paragraph adds
  // margins absent from a rendered Markdown table.
  const cell = parent?.type.name === 'table_cell' || parent?.type.name === 'table_header';
  const dom = document.createElement(cell ? 'span' : 'p');
  return { dom, contentDOM: dom };
}

function displayMathRoot(): HTMLElement {
  const root = document.createElement('div');
  root.className = 'math math-display';
  return root;
}

function codeRoot(): HTMLElement {
  const root = document.createElement('div');
  root.className = 'markdown-editor__code';
  return root;
}

export function useMarkdownNodeViews() {
  const factory = useNodeViewFactory();
  return () => [
    $view(mdRawInline.node, () => factory({ component: RawFragment, as: 'span' })),
    $view(mdRawBlock.node, () => factory({ component: RawFragment, as: 'div' })),
    $view(mdFrontmatter.node, () => factory({ component: Frontmatter, as: 'div' })),
    $view(mdMathBlock.node, () => factory({ component: MathView, as: displayMathRoot })),
    $view(mdMathInline.node, () => factory({ component: MathView, as: 'span' })),
    $view(mdMermaid.node, () =>
      factory({
        component: MermaidView,
        as: codeRoot,
        // Let the diagram handle clicks before ProseMirror turns them into atom selections.
        stopEvent: () => true,
      }),
    ),
    $view(imageSchema.node, () => factory({ component: ImageView, as: 'span' })),
    $view(paragraphSchema.node, () => paragraphView),
    $view(codeBlockSchema.node, () =>
      factory({ component: CodeView, as: codeRoot, contentAs: 'code' }),
    ),
    $view(listItemSchema.node, () => taskItem),
  ];
}

export function markdownViewDecorations(doc: ProseNode): DecorationSet {
  const decorations: Decoration[] = [];
  const definitions = new Map<string, string>();
  const references: { pos: number; id: string }[] = [];
  const footnotes = new Map<string, { node: ProseNode; pos: number }>();
  const noteReferences: { pos: number; id: string }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'md_raw_block' && node.attrs.shape === 'definition') {
      const id = String(node.attrs.reference);
      if (!definitions.has(id)) definitions.set(id, String(node.attrs.value));
    }
    if (node.type.name === 'md_raw_inline' && node.attrs.reference) {
      references.push({ pos, id: String(node.attrs.reference) });
    }
    if (node.type.name === 'md_raw_block' && node.attrs.shape === 'footnoteDefinition') {
      const id = String(node.attrs.footnote);
      if (!footnotes.has(id)) footnotes.set(id, { node, pos });
    }
    if (node.type.name === 'md_raw_inline' && node.attrs.footnote) {
      noteReferences.push({ pos, id: String(node.attrs.footnote) });
    }
    if (node.type.name === 'md_alert') {
      const type = node.attrs.alertType as AlertType;
      decorations.push(
        Decoration.widget(
          pos + 1,
          () => {
            const title = document.createElement('div');
            title.className = 'markdown-alert-title';
            title.textContent = alertLabel(type);
            return title;
          },
          { side: -1, key: `markdown-alert-title:${type}` },
        ),
      );
    }
    if (node.type.name !== 'code_block') return;
    const lang = String(node.attrs.language ?? '').toLowerCase();
    let offset = pos + 1;
    for (const line of node.textContent.split('\n')) {
      for (const segment of highlightLine(line, lang || null)) {
        const end = offset + segment.text.length;
        if (segment.cls && end > offset)
          decorations.push(Decoration.inline(offset, end, { class: segment.cls }));
        offset = end;
      }
      offset += 1;
    }
  });
  for (const { pos, id } of references) {
    const definition = definitions.get(id);
    if (definition !== undefined)
      decorations.push(Decoration.node(pos, pos + 1, {}, { definition }));
  }
  const numbered = new Map<string, { number: string; count: number }>();
  for (const { pos, id } of noteReferences) {
    if (!footnotes.has(id)) continue;
    const note = numbered.get(id) ?? { number: String(numbered.size + 1), count: 0 };
    note.count += 1;
    numbered.set(id, note);
    const anchor = note.count === 1 ? note.number : `${note.number}-${note.count}`;
    decorations.push(Decoration.node(pos, pos + 1, {}, { note: note.number, anchor }));
  }
  if (numbered.size) {
    const suffix = [...definitions.values()].join('\n');
    for (const [id, { number, count }] of numbered) {
      const entry = footnotes.get(id);
      if (!entry) continue;
      const { node, pos } = entry;
      const source = String(node.attrs.value).replace(/^\[\^[^\]]+\]/, '[^note]');
      const fragment = `${'[^note] '.repeat(count).trimEnd()}\n\n${source}\n\n${suffix}`;
      decorations.push(Decoration.node(pos, pos + node.nodeSize, {}, { note: number, fragment }));
    }
  }
  return DecorationSet.create(doc, decorations);
}
