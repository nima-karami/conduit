import type { MdBlock } from './md-blocks';
import { dominantEol, type Eol, rewrapFence } from './plan-splice';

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
  oldText: string,
  oldBlocks: readonly MdBlock[],
  items: readonly MdSpliceItem[],
): string {
  const first = oldBlocks[0];
  const last = oldBlocks[oldBlocks.length - 1];
  const eol = dominantEol(oldText);
  let out = first ? oldText.slice(0, first.start) : oldText;
  let previousKeep: number | undefined;
  for (const [index, item] of items.entries()) {
    if (index > 0) {
      out +=
        previousKeep !== undefined && item.kind === 'keep' && item.oldIndex === previousKeep + 1
          ? oldText.slice(oldBlocks[previousKeep].end, oldBlocks[item.oldIndex].start)
          : eol + eol;
    }
    out += blockText(oldText, oldBlocks, item, eol);
    previousKeep = item.kind === 'keep' ? item.oldIndex : undefined;
  }
  return out + (last ? oldText.slice(last.end) : '');
}

function blockText(text: string, blocks: readonly MdBlock[], item: MdSpliceItem, eol: Eol): string {
  if (item.kind === 'new') {
    const source = item.source.replace(/[\r\n]+$/, '');
    const old = item.replaces === undefined ? undefined : blocks[item.replaces];
    const fenced = old && rewrapFence(text.slice(old.start, old.end), source, eol);
    return fenced ?? source.replace(/\r\n?|\n/g, eol);
  }

  const old = blocks[item.oldIndex];
  if (item.kind === 'list') return listText(text, old, item.items, eol);
  return text.slice(old.start, old.end);
}

function listText(
  text: string,
  block: MdBlock,
  items: readonly MdListItemSplice[],
  eol: Eol,
): string {
  const oldItems = block.items;
  if (!oldItems?.length) throw new Error('Expected an existing Markdown list');
  if (
    items.length === oldItems.length &&
    items.every((item, index) => item.kind === 'keep' && item.oldItem === index)
  ) {
    return text.slice(block.start, block.end);
  }

  const marker = /^(\d*)([.)*+-])/.exec(oldItems[0].source);
  if (!marker) throw new Error('Missing Markdown list marker');
  const firstNumber = Number(marker[1]);
  const delimiter = marker[2];
  const gaps = oldItems.slice(1).map((item, index) => text.slice(oldItems[index].end, item.start));
  const loose = gaps.some((gap) => /\n[ \t]*\n/.test(gap.replace(/\r\n?/g, '\n')));
  const separator = loose ? eol + eol : eol;

  let out = '';
  let previousKeep: number | undefined;
  for (const [index, item] of items.entries()) {
    if (index > 0) {
      out +=
        previousKeep !== undefined && item.kind === 'keep' && item.oldItem === previousKeep + 1
          ? gaps[previousKeep]
          : separator;
    }

    const number = String(firstNumber + index);
    if (item.kind === 'keep') {
      const old = oldItems[item.oldItem];
      const source = text.slice(old.start, old.end);
      out += block.ordered ? source.replace(/^\d+/, number) : source;
    } else {
      const prefix = `${block.ordered ? number : ''}${delimiter} `;
      const indent = ' '.repeat(prefix.length);
      const [first, ...rest] = item.content.split(/\r\n?|\n/);
      out += prefix + first + rest.map((line) => eol + indent + line).join('');
    }
    previousKeep = item.kind === 'keep' ? item.oldItem : undefined;
  }
  return out;
}
