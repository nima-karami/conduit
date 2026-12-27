import {
  defaultValueCtx,
  Editor,
  editorViewCtx,
  editorViewOptionsCtx,
  remarkStringifyOptionsCtx,
  rootCtx,
} from '@milkdown/kit/core';
import { history } from '@milkdown/kit/plugin/history';
import { headingIdGenerator, linkAttr } from '@milkdown/kit/preset/commonmark';
import { undo } from '@milkdown/kit/prose/history';
import { AllSelection, Selection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { replaceAll } from '@milkdown/kit/utils';
import { Milkdown, MilkdownProvider, useEditor } from '@milkdown/react';
import { ProsemirrorAdapterProvider } from '@prosemirror-adapter/react';
import { type Ref, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { proseHistory } from '../editor/prose-history';
import 'katex/dist/katex.min.css';
import '../appearance/hljs-theme.css';
import { scrollBehavior } from '../motion/allowed';
import type { MarkdownBase } from './md-editor-emit';
import { markdownEmission, markdownHeadingIds, markdownKeymaps } from './md-editor-plugins';
import { markdownPreset } from './md-editor-schema';
import {
  MarkdownEditorPath,
  markdownViewDecorations,
  useMarkdownNodeViews,
} from './md-editor-views';

export interface MarkdownEditorProps {
  path: string;
  text: string;
  readOnly: boolean;
  onText(next: string): void;
  onRefused(reason: string, blockText: string): void;
  onLinkActivate(href: string, event: MouseEvent): void;
  onDocChanged(): void;
  ref?: Ref<MarkdownEditorHandle>;
}

export interface MarkdownEditorHandle {
  contentDom(): HTMLElement | null;
  focus(): void;
  undo(): boolean;
  selectAll(): void;
  /** What Ctrl+V does with this clipboard: formatted where it says how, else the words. */
  paste(text: string, html: string): void;
  elementForLine(line: number): HTMLElement | null;
  lineForElement(el: Node): number | null;
}

function elementForLine(view: EditorView, base: MarkdownBase, line: number): HTMLElement | null {
  if (!Number.isInteger(line) || line < 1 || !base.blocks.length) return null;
  const endings = /\r\n?|\n/g;
  let offset = 0;
  for (let current = 1; current < line; current += 1) {
    const ending = endings.exec(base.text);
    if (!ending) return null;
    offset = endings.lastIndex;
  }
  let index = 0;
  while (index + 1 < base.blocks.length && base.blocks[index + 1].start <= offset) index += 1;
  let element: HTMLElement | null = null;
  view.state.doc.forEach((node, pos) => {
    if (node !== base.nodes[index] || element) return;
    const rendered = view.nodeDOM(pos);
    if (rendered instanceof HTMLElement) element = rendered;
  });
  return element;
}

function lineForElement(view: EditorView, base: MarkdownBase, el: Node): number | null {
  if (!view.dom.contains(el)) return null;
  let line: number | null = null;
  view.state.doc.forEach((node, pos) => {
    if (line !== null || !view.nodeDOM(pos)?.contains(el)) return;
    const block = base.blocks[base.nodes.indexOf(node)];
    if (block) line = base.text.slice(0, block.start).split(/\r\n?|\n/).length;
  });
  return line;
}

function MarkdownSurface({
  text,
  readOnly,
  onDocChanged,
  onText,
  onRefused,
  onLinkActivate,
  ref,
}: MarkdownEditorProps) {
  const latest = useRef({ text, readOnly, onDocChanged, onText, onRefused });
  latest.current = { text, readOnly, onDocChanged, onText, onRefused };
  const loaded = useRef<string | undefined>(undefined);
  const reloading = useRef(false);
  const base = useRef<MarkdownBase | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const makeNodeViews = useMarkdownNodeViews();
  const { get, loading } = useEditor(
    (root) =>
      Editor.make()
        .config((ctx) => {
          ctx.set(rootCtx, root);
          loaded.current = latest.current.text;
          ctx.set(defaultValueCtx, loaded.current);
          ctx.set(headingIdGenerator.key, () => '');
          ctx.set(linkAttr.key, (mark) => ({ 'data-md-href': mark.attrs.href }));
          ctx.update(remarkStringifyOptionsCtx, (options) => {
            const handlers = options.handlers;
            const emphasis = handlers?.emphasis;
            const strong = handlers?.strong;
            if (!emphasis || !strong)
              throw new Error('Missing Milkdown emphasis or strong serializer');
            return {
              ...options,
              bullet: '-',
              emphasis: '*',
              strong: '*',
              fence: '`',
              rule: '-',
              handlers: {
                ...handlers,
                emphasis: (node, parent, state, info) =>
                  emphasis({ ...node, marker: '*' }, parent, state, info),
                strong: (node, parent, state, info) =>
                  strong({ ...node, marker: '*' }, parent, state, info),
              },
            } as const;
          });
          ctx.set(editorViewOptionsCtx, {
            attributes: {
              class: 'markdown markdown-editor__content',
              'aria-label': 'Document text',
            },
            editable: () => !latest.current.readOnly,
            decorations: (state) => markdownViewDecorations(state.doc),
            dispatchTransaction(this: EditorView, transaction) {
              this.updateState(this.state.apply(transaction));
              if (transaction.docChanged) latest.current.onDocChanged();
            },
          });
        })
        .use(markdownKeymaps)
        .use(markdownPreset)
        .use(
          markdownEmission({
            text: () => loaded.current ?? latest.current.text,
            reloading: () => reloading.current,
            baseChanged(next) {
              base.current = next;
            },
            emit(next) {
              loaded.current = next;
              latest.current.onText(next);
            },
            refuse: (reason, blockText) => latest.current.onRefused(reason, blockText),
          }),
        )
        .use(history)
        .use(proseHistory)
        .use(markdownHeadingIds)
        .use(makeNodeViews()),
    [],
  );

  const ready = !loading ? get() : undefined;
  const view = ready?.ctx.get(editorViewCtx);
  useImperativeHandle(
    ref,
    () => ({
      contentDom: () => view?.dom ?? null,
      focus: () => view?.focus(),
      undo: () => !!view && undo(view.state, view.dispatch),
      selectAll: () => view?.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc))),
      paste(text, html) {
        if (!view?.editable) return;
        if (html) view.pasteHTML(html);
        else if (text) view.pasteText(text);
      },
      elementForLine: (line) =>
        view && base.current ? elementForLine(view, base.current, line) : null,
      lineForElement: (el) =>
        view && base.current ? lineForElement(view, base.current, el) : null,
    }),
    [view],
  );

  useLayoutEffect(() => {
    if (!view) return;
    view.setProps({ editable: () => !readOnly });
    for (const input of view.dom.querySelectorAll<HTMLInputElement>(
      'li.task-list-item input[type=checkbox]',
    )) {
      input.disabled = readOnly;
    }
  }, [readOnly, view]);

  useLayoutEffect(() => {
    if (!ready || !view) return;
    if (text !== loaded.current) {
      const { $head } = view.state.selection;
      const caretBlock = view.hasFocus() && $head.depth > 0 ? $head.node(1) : null;
      const caretIndex = $head.index(0);
      const caretOffset = caretBlock ? $head.pos - $head.start(1) : 0;
      const top = view.dom.scrollTop;
      loaded.current = text;
      reloading.current = true;
      try {
        ready.action(replaceAll(text, true));
        if (caretBlock) {
          let target: { pos: number; size: number } | undefined;
          view.state.doc.forEach((node, pos, index) => {
            if (
              node.eq(caretBlock) ||
              (!target && index === caretIndex && node.type === caretBlock.type)
            ) {
              target = { pos, size: node.content.size };
            }
          });
          if (target) {
            const pos = target.pos + 1 + Math.min(caretOffset, target.size);
            const selection = Selection.near(view.state.doc.resolve(pos));
            view.dispatch(view.state.tr.setSelection(selection));
          }
        }
        view.dom.scrollTop = top;
      } finally {
        reloading.current = false;
      }
    }
    latest.current.onDocChanged();
  }, [ready, text, view]);

  useLayoutEffect(() => {
    const container = surface.current;
    if (!container || !view) return;
    function link(event: MouseEvent) {
      const anchor = event.target instanceof Element ? event.target.closest('a') : null;
      if (!anchor || !view?.dom.contains(anchor)) return;
      const href = anchor.getAttribute('data-md-href') ?? anchor.getAttribute('href');
      event.preventDefault();
      if (!href) return;
      if (event.button === 1 || (event.button === 0 && (event.metaKey || event.ctrlKey))) {
        onLinkActivate(href, event);
      } else if (event.button === 0 && href.startsWith('#')) {
        const id = href.slice(1);
        const target = Array.from(view.dom.querySelectorAll<HTMLElement>('[id]')).find(
          (element) => element.id === id,
        );
        target?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'start' });
      }
    }
    function suppressMiddleDefault(event: MouseEvent) {
      if (event.button === 1 && event.target instanceof Element && event.target.closest('a')) {
        event.preventDefault();
      }
    }
    container.addEventListener('click', link, true);
    container.addEventListener('auxclick', link, true);
    container.addEventListener('mousedown', suppressMiddleDefault, true);
    container.addEventListener('mouseup', suppressMiddleDefault, true);
    return () => {
      container.removeEventListener('click', link, true);
      container.removeEventListener('auxclick', link, true);
      container.removeEventListener('mousedown', suppressMiddleDefault, true);
      container.removeEventListener('mouseup', suppressMiddleDefault, true);
    };
  }, [onLinkActivate, view]);

  return (
    <div
      className="markdown-editor__surface"
      ref={surface}
      tabIndex={-1}
      style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}
    >
      <Milkdown />
      <div className="sr-only markdown-editor__exit" tabIndex={-1} />
    </div>
  );
}

export function MarkdownEditor(props: MarkdownEditorProps) {
  // The adapter renders node-view portals alongside MarkdownSurface.
  return (
    <MilkdownProvider>
      <MarkdownEditorPath.Provider value={props.path}>
        <ProsemirrorAdapterProvider>
          <MarkdownSurface {...props} />
        </ProsemirrorAdapterProvider>
      </MarkdownEditorPath.Provider>
    </MilkdownProvider>
  );
}
