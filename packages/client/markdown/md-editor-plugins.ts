import { toggleMark } from '@milkdown/kit/prose/commands';
import { closeHistory } from '@milkdown/kit/prose/history';
import { keydownHandler } from '@milkdown/kit/prose/keymap';
import { Fragment, type Node as ProseNode } from '@milkdown/kit/prose/model';
import { splitListItem } from '@milkdown/kit/prose/schema-list';
import { AllSelection, Plugin, TextSelection } from '@milkdown/kit/prose/state';
import { AttrStep } from '@milkdown/kit/prose/transform';
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view';
import { $prose, getMarkdown } from '@milkdown/kit/utils';
import { SlugFactory } from '../slugify';
import { emitMarkdown, type MarkdownBase, markdownBase } from './md-editor-emit';
import { mdParsed, mdTopLevelNodes } from './md-editor-schema';

export const markdownHeadingIds = $prose(
  () =>
    new Plugin<DecorationSet>({
      state: {
        init: (_config, state) => decorations(state.doc),
        apply(transaction, previous) {
          if (!transaction.docChanged) return previous;
          const touchesHeading = transaction.steps.some((step, index) => {
            const old = transaction.docs[index];
            const next = transaction.docs[index + 1] ?? transaction.doc;
            if (step instanceof AttrStep) return old.nodeAt(step.pos)?.type.name === 'heading';
            let heading = false;
            step.getMap().forEach((oldFrom, oldTo, newFrom, newTo) => {
              heading ||= hasHeading(old, oldFrom, oldTo) || hasHeading(next, newFrom, newTo);
            });
            return heading;
          });
          return touchesHeading
            ? decorations(transaction.doc)
            : previous.map(transaction.mapping, transaction.doc);
        },
      },
      props: {
        decorations(state) {
          const anchors = this.getState(state);
          const { selection } = state;
          if (!anchors || !(selection instanceof TextSelection) || !selection.empty) return anchors;
          const { $head } = selection;
          if ($head.parent.type.name !== 'heading') return anchors;
          return anchors.add(state.doc, [
            Decoration.node($head.before(), $head.after(), { class: 'markdown-heading-current' }),
          ]);
        },
      },
    }),
);

function hasHeading(doc: ProseNode, from: number, to: number): boolean {
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    if (node.type.name === 'heading') found = true;
    return !found;
  });
  return found;
}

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
  baseChanged(base: MarkdownBase): void;
  refuse(reason: string, blockText: string): void;
}

export function markdownEmission(options: EmissionOptions) {
  return $prose((ctx) => {
    let base: MarkdownBase;
    let loaded: { doc: ProseNode; base: MarkdownBase };
    const versions: { doc: ProseNode; base: MarkdownBase }[] = [];
    return new Plugin({
      state: {
        init(_config, state) {
          base = markdownBase(options.text(), state.doc, ctx.get(mdParsed.key));
          ctx.set(mdParsed.key, null);
          loaded = { doc: state.doc, base };
          versions.length = 0;
          options.baseChanged(base);
          return null;
        },
        apply: () => null,
      },
      view() {
        return {
          update: (view, previous) => {
            const doc = view.state.doc;
            if (options.reloading() || doc.eq(previous.doc)) return;
            let restored = loaded.doc.eq(doc) ? loaded.base : undefined;
            for (let index = versions.length - 1; !restored && index >= 0; index -= 1) {
              const version = versions[index];
              if (version.doc.eq(doc)) restored = version.base;
            }
            const serialize = (from: number, to: number) => getMarkdown({ from, to })(ctx);
            const result = restored
              ? { base: { ...restored, nodes: mdTopLevelNodes(doc) } }
              : emitMarkdown(base, doc, serialize);
            if ('reason' in result) {
              const from = previous.doc.content.findDiffStart(doc.content);
              const block = from === null ? null : doc.childAfter(from);
              const source = block?.node
                ? serialize(block.offset, block.offset + block.node.nodeSize).replace(
                    /[\r\n]+$/,
                    '',
                  )
                : '';
              options.refuse(result.reason, source);
              return;
            }
            const oldText = base.text;
            base = result.base;
            if (!restored) {
              versions.push({ doc, base });
              if (versions.length > 101) versions.shift();
            }
            options.baseChanged(base);
            if (oldText !== base.text) options.emit(base.text);
          },
        };
      },
    });
  });
}

function move(view: EditorView, direction: -1 | 1): boolean {
  const browser = view.dom.ownerDocument.getSelection();
  // A move shortcut can arrive before ProseMirror observes the selection from a click.
  if (
    view.state.selection instanceof TextSelection &&
    view.hasFocus() &&
    browser?.anchorNode &&
    browser.focusNode &&
    view.dom.contains(browser.anchorNode) &&
    view.dom.contains(browser.focusNode)
  ) {
    const { doc, selection, tr } = view.state;
    const anchor = view.posAtDOM(browser.anchorNode, browser.anchorOffset);
    const head = view.posAtDOM(browser.focusNode, browser.focusOffset);
    const current = TextSelection.between(doc.resolve(anchor), doc.resolve(head));
    if (!selection.eq(current)) view.dispatch(tr.setSelection(current));
  }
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
  if (current.type.name === 'md_frontmatter' || other.type.name === 'md_frontmatter') return true;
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
  view.dispatch(closeHistory(view.state.tr));
  return true;
}

const markdownKeys = keydownHandler({
  'Mod-Shift-ArrowUp': (_state, _dispatch, view) => (view ? move(view, -1) : false),
  'Mod-Shift-ArrowDown': (_state, _dispatch, view) => (view ? move(view, 1) : false),
  'Mod-d': (state, dispatch) => {
    const pos = state.selection.$from;
    const node = state.doc.maybeChild(pos.index(0));
    if (node) {
      const duplicate = node.type.create(node.attrs, node.content, node.marks);
      dispatch?.(closeHistory(state.tr.insert(pos.posAtIndex(pos.index(0) + 1, 0), duplicate)));
    }
    return true;
  },
  'Mod-Shift-S': (state, dispatch) =>
    toggleMark(state.schema.marks.strike_through)(state, dispatch),
  Enter: (state, dispatch) =>
    splitListItem(state.schema.nodes.list_item)(
      state,
      dispatch &&
        ((tr) => {
          const { $from } = tr.selection;
          const item = $from.depth > 1 ? $from.node(-1) : undefined;
          if (
            item?.type.name === 'list_item' &&
            item.attrs.spread &&
            item.childCount === 1 &&
            !$from.parent.content.size
          ) {
            tr.setNodeAttribute($from.before(-1), 'spread', false);
          }
          dispatch(tr);
        }),
    ),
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
    const exit = view?.dom
      .closest('.markdown-editor__surface')
      ?.querySelector<HTMLElement>('.markdown-editor__exit');
    exit?.focus();
    return Boolean(exit);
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
