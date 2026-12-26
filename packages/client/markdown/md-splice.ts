import { dominantEol, type Eol, rewrapFence } from '../plans/plan-splice';
import type { MdBlock } from './md-blocks';

/** A list block's items in their new order; `content` is the item WITHOUT its marker. */
export type MdListItemSplice = { kind: 'keep'; oldItem: number } | { kind: 'new'; content: string };

export type MdSpliceItem =
  | { kind: 'keep'; oldIndex: number }
  | { kind: 'new'; source: string; replaces?: number }
  | { kind: 'list'; oldIndex: number; items: readonly MdListItemSplice[] };

/**
 * Rebuilds a markdown text from kept and new blocks. The invariants are the plan's (Contracts,
 * `spliceMarkdown`): kept blocks, gaps between blocks in adjacent old slots, and the text before
 * the first and after the last block are copied unchanged.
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
  let previous: MdSpliceItem | undefined;
  for (const item of items) {
    if (item.kind === 'list' && item.items.length === 0) continue;
    if (previous) {
      const left = previous.kind === 'new' ? previous.replaces : previous.oldIndex;
      const right = item.kind === 'new' ? item.replaces : item.oldIndex;
      out +=
        left !== undefined && right === left + 1
          ? oldText.slice(oldBlocks[left].end, oldBlocks[right].start)
          : eol + eol;
    }
    out += blockText(oldText, oldBlocks, item, eol);
    previous = item;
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
  const hasBlankLine = (gap: string) => /\n[ \t]*\n/.test(gap.replace(/\r\n?/g, '\n'));
  const loose = gaps.some(hasBlankLine);

  let out = '';
  let previousKeep: number | undefined;
  for (const [index, item] of items.entries()) {
    const keep = item.kind === 'keep' ? item.oldItem : undefined;
    if (index > 0) {
      if (previousKeep !== undefined && keep === previousKeep + 1) {
        out += gaps[previousKeep];
      } else {
        const gapIndex = previousKeep ?? (keep ?? 0) - 1;
        const localGap =
          keep === undefined || previousKeep === undefined ? gaps[gapIndex] : undefined;
        const useBlankLine = localGap === undefined ? loose : hasBlankLine(localGap);
        out += useBlankLine ? eol + eol : eol;
      }
    }

    const number = String(firstNumber + index);
    if (item.kind === 'keep') {
      const old = oldItems[item.oldItem];
      const source = text.slice(old.start, old.end);
      out += block.ordered ? renumberItem(source, number) : source;
    } else {
      const prefix = `${block.ordered ? number : ''}${delimiter} `;
      const indent = ' '.repeat(prefix.length);
      const [first, ...rest] = item.content.split(/\r\n?|\n/);
      out += prefix + first + rest.map((line) => eol + (line.trim() ? indent + line : '')).join('');
    }
    previousKeep = keep;
  }
  return out;
}

function renumberItem(source: string, number: string): string {
  const oldNumber = /^\d+/.exec(source)?.[0];
  if (!oldNumber) throw new Error('Missing Markdown list item number');

  const widthChange = number.length - oldNumber.length;
  const content = source.slice(oldNumber.length);
  if (widthChange === 0) return number + content;
  const shifted = content.replace(
    /(\r\n|\r|\n)( *)(?![ \t]*(?:[\r\n]|$))/g,
    (_, ending: string, spaces: string) =>
      ending + (widthChange > 0 ? spaces + ' '.repeat(widthChange) : spaces.slice(-widthChange)),
  );
  return number + shifted;
}
