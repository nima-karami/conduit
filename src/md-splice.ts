import type { MdBlock } from './md-blocks';

/** A list block's items in their new order; `content` is the item WITHOUT its marker. */
export type MdListItemSplice = { kind: 'keep'; oldItem: number } | { kind: 'new'; content: string };

export type MdSpliceItem =
  | { kind: 'keep'; oldIndex: number }
  | { kind: 'new'; source: string; replaces?: number }
  | { kind: 'list'; oldIndex: number; items: readonly MdListItemSplice[] };

/**
 * Rebuilds a markdown text from kept and new blocks. The invariants are the plan's (Contracts,
 * `spliceMarkdown`): kept blocks, the gaps between kept neighbours, and the text before the first
 * and after the last block are copied unchanged.
 */
export function spliceMarkdown(
  _oldText: string,
  _oldBlocks: readonly MdBlock[],
  _items: readonly MdSpliceItem[],
): string {
  throw new Error('not built: spliceMarkdown (plan Slice 1, Task 1.2)');
}
