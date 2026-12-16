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
import {
  type MouseEvent as ReactMouseEvent,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from 'react';
import 'katex/dist/katex.min.css';
import '../hljs-theme.css';
import { markdownHeadingIds } from '../md-editor-plugins';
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
  onLinkActivate,
  ref,
}: MarkdownEditorProps) {
  const latest = useRef({ text, readOnly, onDocChanged });
  latest.current = { text, readOnly, onDocChanged };
  const loaded = useRef<string | undefined>(undefined);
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
          ctx.update(
            remarkStringifyOptionsCtx,
            (options) =>
              ({
                ...options,
                bullet: '-',
                emphasis: '*',
                strong: '*',
                fence: '`',
                rule: '-',
              }) as const,
          );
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
        .use(markdownPreset)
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
      ready.action(replaceAll(text, true));
      loaded.current = text;
    }
    latest.current.onDocChanged();
  }, [ready, text]);

  function link(event: ReactMouseEvent<HTMLDivElement>) {
    const anchor = event.target instanceof Element ? event.target.closest('a') : null;
    if (!anchor) return;
    const href = anchor.getAttribute('data-md-href') ?? anchor.getAttribute('href');
    event.preventDefault();
    if (href && (event.button === 1 || (event.button === 0 && (event.metaKey || event.ctrlKey)))) {
      onLinkActivate(href, event.nativeEvent);
    }
  }

  function suppressMiddleDefault(event: ReactMouseEvent<HTMLDivElement>) {
    if (event.button === 1 && event.target instanceof Element && event.target.closest('a')) {
      event.preventDefault();
    }
  }

  return (
    <div
      className="markdown-editor__surface"
      onClickCapture={link}
      onAuxClickCapture={link}
      onMouseDownCapture={suppressMiddleDefault}
      onMouseUpCapture={suppressMiddleDefault}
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
