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
import type { EditorView } from '@milkdown/kit/prose/view';
import { replaceAll } from '@milkdown/kit/utils';
import { Milkdown, MilkdownProvider, useEditor } from '@milkdown/react';
import { ProsemirrorAdapterProvider } from '@prosemirror-adapter/react';
import { type Ref, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import 'katex/dist/katex.min.css';
import '../hljs-theme.css';
import { markdownEmission, markdownHeadingIds, markdownKeymaps } from '../md-editor-plugins';
import { markdownPreset } from '../md-editor-schema';
import {
  MarkdownEditorPath,
  markdownViewDecorations,
  useMarkdownNodeViews,
} from '../md-editor-views';

export interface MarkdownEditorProps {
  path: string;
  text: string;
  readOnly: boolean;
  onText(next: string): void;
  onRefused(reason: string): void;
  onLinkActivate(href: string, event: MouseEvent): void;
  onDocChanged(): void;
  ref?: Ref<MarkdownEditorHandle>;
}

export interface MarkdownEditorHandle {
  contentDom(): HTMLElement | null;
  focus(): void;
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
                  handlers?.emphasis?.({ ...node, marker: '*' }, parent, state, info) ??
                  state.containerPhrasing(node, info),
                strong: (node, parent, state, info) =>
                  handlers?.strong?.({ ...node, marker: '*' }, parent, state, info) ??
                  state.containerPhrasing(node, info),
              },
            } as const;
          });
          ctx.set(editorViewOptionsCtx, {
            attributes: { class: 'markdown markdown-editor__content' },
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
            emit(next) {
              loaded.current = next;
              latest.current.onText(next);
            },
            refuse: (reason) => latest.current.onRefused(reason),
          }),
        )
        .use(history)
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
    if (!ready) return;
    if (text !== loaded.current) {
      loaded.current = text;
      reloading.current = true;
      try {
        ready.action(replaceAll(text, true));
      } finally {
        reloading.current = false;
      }
    }
    latest.current.onDocChanged();
  }, [ready, text]);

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
        target?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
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
    </div>
  );
}

export function MarkdownEditor(props: MarkdownEditorProps) {
  return (
    <MilkdownProvider>
      <ProsemirrorAdapterProvider>
        <MarkdownEditorPath.Provider value={props.path}>
          <MarkdownSurface {...props} />
        </MarkdownEditorPath.Provider>
      </ProsemirrorAdapterProvider>
    </MilkdownProvider>
  );
}
