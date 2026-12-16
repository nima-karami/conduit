import { Plugin } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';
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
