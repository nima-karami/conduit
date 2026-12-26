import { redo, undo } from '@milkdown/kit/prose/history';
import { keydownHandler } from '@milkdown/kit/prose/keymap';
import { type Command, Plugin } from '@milkdown/kit/prose/state';
import { $prose } from '@milkdown/kit/utils';
import { type ProseView, proseViewOf, proseViews, runProseHistory } from './prose-views';

// An empty stack must still consume the chord before the explorer sees it.
const redoKey: Command = (_state, _dispatch, view) => runProseHistory(view?.dom ?? null, 'redo');
const historyKeys = keydownHandler({
  'Mod-z': (_state, _dispatch, view) => runProseHistory(view?.dom ?? null, 'undo'),
  'Shift-Mod-z': redoKey,
  'Shift-Mod-Z': redoKey,
  'Mod-y': redoKey,
});

export const proseHistory = $prose(
  () =>
    new Plugin({
      view(view) {
        const entry: ProseView = {
          get editable() {
            return view.editable;
          },
          history: (command) => {
            (command === 'undo' ? undo : redo)(view.state, view.dispatch);
          },
        };
        proseViews.set(view.dom, entry);
        // Node views stop events before ProseMirror's keymap sees them.
        const onKey = (event: KeyboardEvent) => {
          if (
            event.defaultPrevented ||
            event.isComposing ||
            !(event.target instanceof Element) ||
            event.target === view.dom ||
            proseViewOf(event.target) !== entry
          )
            return;
          if (historyKeys(view, event)) event.preventDefault();
        };
        view.dom.addEventListener('keydown', onKey);
        return {
          destroy() {
            view.dom.removeEventListener('keydown', onKey);
            proseViews.delete(view.dom);
          },
        };
      },
      props: { handleKeyDown: historyKeys },
    }),
);
