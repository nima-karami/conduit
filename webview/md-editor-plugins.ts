import { toggleMark } from '@milkdown/kit/prose/commands';
import { closeHistory, isHistoryTransaction } from '@milkdown/kit/prose/history';
import { keydownHandler } from '@milkdown/kit/prose/keymap';
import { Fragment, type Node as ProseNode } from '@milkdown/kit/prose/model';
import { AllSelection, Plugin, TextSelection } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view';
import { $prose, getMarkdown } from '@milkdown/kit/utils';
import { emitMarkdown, type MarkdownBase, markdownBase } from './md-editor-emit';
import { mdTopLevelNodes } from './md-editor-schema';
import { SlugFactory } from './slugify';

export const markdownHeadingIds = $prose(
  () =>
    new Plugin<DecorationSet>({
      state: {
        init: (_config, state) => decorations(state.doc),
        apply: (transaction, previous) =>
          transaction.docChanged ? decorations(transaction.doc) : previous,
      },
      props: {
        decorations(state) {
          return this.getState(state);
        },
      },
    }),
);

function decorations(doc: Parameters<typeof DecorationSet.create>[0]): DecorationSet {
  const slugs = new SlugFactory();
  const marks: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'heading') return;
    const text = node
      .textBetween(0, node.content.size, '', (leaf) =>
        String(leaf.attrs.label ?? leaf.attrs.value ?? ''),
      )
      .trim();
    if (!text) return;
    const id = slugs.slug(text);
    marks.push(Decoration.node(pos, pos + node.nodeSize, { id }));
    if (Number(node.attrs.level) <= 4) {
      marks.push(
        Decoration.widget(
          pos + 1,
          () => {
            const anchor = document.createElement('a');
            anchor.className = 'markdown-heading-anchor';
            anchor.href = `#${id}`;
            anchor.tabIndex = 0;
            anchor.setAttribute('aria-label', `Link to ${id}`);
            return anchor;
          },
          { side: -1, key: `markdown-heading-anchor:${id}` },
        ),
      );
    }
  });
  return DecorationSet.create(doc, marks);
}

interface EmissionOptions {
  text(): string;
  reloading(): boolean;
  emit(text: string): void;
  refuse(reason: string): void;
}

function blockLines(base: MarkdownBase): number[] {
  const lines: number[] = [];
  let line = 1;
  const endOfLine = /\r\n?|\n/g;
  let match = endOfLine.exec(base.text);
  for (const block of base.blocks) {
    while (match && match.index < block.start) {
      line += 1;
      match = endOfLine.exec(base.text);
    }
    lines.push(line);
  }
  return lines;
}

export function markdownEmission(options: EmissionOptions) {
  return $prose((ctx) => {
    let base: MarkdownBase;
    let lines: number[];
    const versions: { doc: ProseNode; base: MarkdownBase }[] = [];
    const plugin = new Plugin<boolean>({
      state: {
        init(_config, state) {
          base = markdownBase(options.text(), state.doc);
          lines = blockLines(base);
          versions.length = 0;
          versions.push({ doc: state.doc, base });
          return false;
        },
        apply: (tr) => isHistoryTransaction(tr),
      },
      props: {
        decorations(state) {
          const marks: Decoration[] = [];
          let index = 0;
          state.doc.forEach((node, pos) => {
            if (node.type.name === 'paragraph' && !node.content.size) return;
            const line = lines[index];
            if (line !== undefined)
              marks.push(
                Decoration.node(pos, pos + node.nodeSize, { 'data-source-line': String(line) }),
              );
            index += 1;
          });
          return DecorationSet.create(state.doc, marks);
        },
      },
      view() {
        return {
          update: (view, previous) => {
            const doc = view.state.doc;
            if (options.reloading() || doc.eq(previous.doc)) return;
            const restored = plugin.getState(view.state)
              ? versions
                  .slice()
                  .reverse()
                  .find((entry) => entry.doc.eq(doc))?.base
              : undefined;
            const result = restored
              ? { base: { ...restored, nodes: mdTopLevelNodes(doc) } }
              : emitMarkdown(base, doc, (from, to) => getMarkdown({ from, to })(ctx));
            if ('reason' in result) {
              options.refuse(result.reason);
              return;
            }
            const oldLines = lines;
            const oldText = base.text;
            base = result.base;
            lines = blockLines(base);
            versions.push({ doc, base });
            if (versions.length > 101) versions.shift();
            if (oldLines.length !== lines.length || oldLines.some((line, i) => lines[i] !== line)) {
              view.setProps({});
            }
            if (oldText !== base.text) options.emit(base.text);
          },
        };
      },
    });
    return plugin;
  });
}

function move(view: EditorView, direction: -1 | 1): boolean {
  const { selection, tr } = view.state;
  const cursor = selection.$from;
  let depth = 1;
  for (let i = cursor.depth; i > 1; i -= 1) {
    if (cursor.node(i).type.name === 'list_item') {
      depth = i;
      break;
    }
  }
  const parent = cursor.node(Math.min(depth - 1, cursor.depth));
  const index = cursor.index(depth - 1);
  const paired = index + direction;
  if (paired < 0 || paired >= parent.childCount || index >= parent.childCount) return true;
  const current = parent.child(index);
  const other = parent.child(paired);
  const start = depth <= cursor.depth ? cursor.before(depth) : cursor.pos;
  const from = direction < 0 ? start - other.nodeSize : start;
  const to = from + current.nodeSize + other.nodeSize;
  const swapped = direction < 0 ? [current, other] : [other, current];
  const offset = direction * other.nodeSize;
  tr.replaceWith(from, to, Fragment.fromArray(swapped));
  tr.setSelection(
    TextSelection.between(
      tr.doc.resolve(Math.max(from, Math.min(to, selection.anchor + offset))),
      tr.doc.resolve(Math.max(from, Math.min(to, selection.head + offset))),
    ),
  );
  view.dispatch(closeHistory(tr).scrollIntoView());
  return true;
}

const markdownKeys = keydownHandler({
  'Mod-Shift-ArrowUp': (_state, _dispatch, view) => (view ? move(view, -1) : false),
  'Mod-Shift-ArrowDown': (_state, _dispatch, view) => (view ? move(view, 1) : false),
  'Mod-d': (state, dispatch) => {
    const pos = state.selection.$from;
    const node = state.doc.maybeChild(pos.index(0));
    if (node) dispatch?.(closeHistory(state.tr.insert(pos.posAtIndex(pos.index(0) + 1, 0), node)));
    return true;
  },
  'Mod-Shift-S': (state, dispatch) =>
    toggleMark(state.schema.marks.strike_through)(state, dispatch),
  'Mod-Enter': (state, dispatch) => {
    const { $from } = state.selection;
    for (let depth = $from.depth; depth > 0; depth -= 1) {
      const node = $from.node(depth);
      if (node.type.name === 'list_item' && node.attrs.checked != null) {
        dispatch?.(
          state.tr.setNodeMarkup($from.before(depth), undefined, {
            ...node.attrs,
            checked: !node.attrs.checked,
          }),
        );
        return true;
      }
    }
    return false;
  },
  'Mod-a': (state, dispatch) => {
    const { selection, doc } = state;
    const { $from } = selection;
    if ($from.depth === 0) {
      dispatch?.(state.tr.setSelection(new AllSelection(doc)));
      return true;
    }
    const block = TextSelection.between(doc.resolve($from.start(1)), doc.resolve($from.end(1)));
    dispatch?.(state.tr.setSelection(selection.eq(block) ? new AllSelection(doc) : block));
    return true;
  },
  Escape: (_state, _dispatch, view) => {
    const surface = view?.dom.closest<HTMLElement>('.markdown-editor__surface');
    surface?.focus();
    return Boolean(surface);
  },
});

export const markdownKeymaps = $prose(
  () =>
    new Plugin({
      props: {
        handleKeyDown(view, event) {
          if (view.composing) return true;
          return view.editable && markdownKeys(view, event);
        },
      },
    }),
);
