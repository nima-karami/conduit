import type { Node as ProseNode } from '@milkdown/kit/prose/model';
import { keepMap } from '../plans/plan-splice';
import { type MdBlock, type MdBlockKind, splitMarkdown } from './md-blocks';
import { mdKindOf, mdShapeOf, mdTopLevelNodes } from './md-editor-schema';
import { type MdListItemSplice, type MdSpliceItem, spliceMarkdown } from './md-splice';

type Source = { text: string; blocks: readonly MdBlock[] };
export type MarkdownBase = Source & { nodes: readonly ProseNode[] };
type Serialize = (from: number, to: number) => string;

/** `parsed` is what the editor made `doc` from; another text than this one is no use. */
export function markdownBase(
  text: string,
  doc: ProseNode,
  parsed: { text: string; blocks: MdBlock[] } | null,
): MarkdownBase {
  const blocks = parsed?.text === text ? parsed.blocks : splitMarkdown(text);
  return { text, blocks, nodes: mdTopLevelNodes(doc) };
}

function stableMap<T extends object>(old: readonly T[], next: readonly T[]): (number | null)[] {
  let prefix = 0;
  while (prefix < Math.min(old.length, next.length) && old[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < Math.min(old.length, next.length) - prefix &&
    old[old.length - suffix - 1] === next[next.length - suffix - 1]
  )
    suffix += 1;
  const middle = keepMap(
    old.slice(prefix, old.length - suffix),
    next.slice(prefix, next.length - suffix),
  );
  return [
    ...Array.from({ length: prefix }, (_, index) => index),
    ...middle.map((index) => (index === null ? null : index + prefix)),
    ...Array.from({ length: suffix }, (_, index) => old.length - suffix + index),
  ];
}

function identityMap<T extends object>(items: readonly T[]): Map<T, number> {
  const indices = new Map<T, number>();
  items.forEach((item, index) => {
    if (!indices.has(item)) indices.set(item, index);
  });
  return indices;
}

function listItems(
  old: ProseNode,
  next: ProseNode,
  pos: number,
  serialize: Serialize,
): MdListItemSplice[] | undefined {
  const previous = new Map<ProseNode, number>();
  old.forEach((item, _pos, index) => {
    if (!previous.has(item)) previous.set(item, index);
  });
  const items: MdListItemSplice[] = [];
  const used = new Set<number>();
  let failed = false;
  next.forEach((item, offset) => {
    const oldItem = previous.get(item);
    if (oldItem !== undefined && !used.has(oldItem)) {
      used.add(oldItem);
      items.push({ kind: 'keep', oldItem });
      return;
    }
    const from = pos + 1 + offset;
    const source = serialize(from, from + item.nodeSize).trimEnd();
    const marker = /^([-+*]|\d+[.)])([ \t]+|(?=\n|$))/.exec(source);
    if (!marker) {
      failed = true;
      return;
    }
    const [first, ...rest] = source.slice(marker[0].length).split('\n');
    const indentWidth = marker[1].length + Math.max(1, marker[2].length);
    const indent = new RegExp(`^ {1,${indentWidth}}`);
    items.push({
      kind: 'new',
      content: [first, ...rest.map((line) => line.replace(indent, ''))].join('\n'),
    });
  });
  return failed ? undefined : items;
}

export function emitMarkdown(
  base: MarkdownBase,
  doc: ProseNode,
  serialize: Serialize,
): { base: MarkdownBase } | { reason: string } {
  if (base.nodes.length !== base.blocks.length) {
    return { reason: `block count mismatch at ${Math.min(base.nodes.length, base.blocks.length)}` };
  }
  if (
    base.nodes.some(
      (node, index) =>
        mdKindOf(node) !== base.blocks[index].kind || mdShapeOf(node) !== base.blocks[index].shape,
    )
  ) {
    return { reason: 'parse-back mismatch' };
  }
  const nodes = mdTopLevelNodes(doc);
  const kinds = nodes.map(mdKindOf);
  const identity = identityMap(base.nodes);
  const kept = new Set<number>();
  const positions: number[] = [];
  doc.forEach((node, pos) => {
    if (node.type.name !== 'paragraph' || node.content.size) positions.push(pos);
  });
  const oldIndices = nodes.map((node) => {
    const index = identity.get(node);
    if (index === undefined || kept.has(index)) return undefined;
    kept.add(index);
    return index;
  });
  const anchors = stableMap(base.nodes, nodes);
  const replacements = new Map<number, number>();
  let leftNext = -1;
  let leftOld = -1;
  for (let right = 0; right <= nodes.length; right += 1) {
    const rightOld = right === nodes.length ? base.nodes.length : anchors[right];
    if (rightOld === null) continue;
    if (right - leftNext === rightOld - leftOld) {
      for (let i = leftNext + 1; i < right; i += 1) {
        const old = leftOld + i - leftNext;
        if (oldIndices[i] === undefined && !kept.has(old)) replacements.set(i, old);
      }
    }
    leftNext = right;
    leftOld = rightOld;
  }

  const items: MdSpliceItem[] = [];
  for (const [index, node] of nodes.entries()) {
    const keep = oldIndices[index];
    if (keep !== undefined) {
      items.push({ kind: 'keep', oldIndex: keep });
      continue;
    }
    const oldIndex = replacements.get(index);
    const pos = positions[index];
    if (
      oldIndex !== undefined &&
      kinds[index] === 'list' &&
      base.blocks[oldIndex].kind === 'list' &&
      base.nodes[oldIndex].type === node.type
    ) {
      const entries = listItems(base.nodes[oldIndex], node, pos, serialize);
      if (!entries) return { reason: 'parse-back mismatch' };
      items.push({ kind: 'list', oldIndex, items: entries });
      continue;
    }
    const source =
      index === 0 && node.type.name === 'hr' ? '***' : serialize(pos, pos + node.nodeSize);
    if (!source.trim()) return { reason: 'parse-back mismatch' };
    const previous = oldIndex === undefined ? undefined : base.blocks[oldIndex - 1];
    const shortDividerJoin =
      node.type.name === 'hr' &&
      previous?.kind === 'prose' &&
      oldIndex !== undefined &&
      !/\r?\n[ \t]*\r?\n/.test(base.text.slice(previous.end, base.blocks[oldIndex].start));
    items.push({
      kind: 'new',
      source,
      ...(oldIndex === undefined || shortDividerJoin ? {} : { replaces: oldIndex }),
    });
  }

  const text = spliceMarkdown(base.text, base.blocks, items);
  const blocks = validateMarkdownWindows(base, text, items, kinds, nodes.map(mdShapeOf));
  return blocks ? { base: { text, blocks, nodes } } : { reason: 'parse-back mismatch' };
}

interface Window {
  from: number;
  to: number;
  start: number;
  end: number;
}

function shifted(block: MdBlock, index: number, delta: number): MdBlock {
  return {
    ...block,
    index,
    start: block.start + delta,
    end: block.end + delta,
    items:
      block.items?.map((item) => ({
        ...item,
        start: item.start + delta,
        end: item.end + delta,
      })) ?? null,
  };
}

export function validateMarkdownWindows(
  base: Source,
  next: string,
  items: readonly MdSpliceItem[],
  kinds: readonly MdBlockKind[],
  shapes: readonly string[],
): MdBlock[] | undefined {
  const blocks = base.blocks;
  const head = blocks[0]?.start ?? base.text.length;
  const tail = blocks.length ? base.text.length - blocks[blocks.length - 1].end : 0;
  const stable = stableMap<object>(
    blocks,
    items.map((item) => (item.kind === 'keep' ? blocks[item.oldIndex] : {})),
  );
  const windows: Window[] = [];
  const unclosedYaml =
    blocks[0]?.kind !== 'frontmatter' && /^\uFEFF?---[ \t]*(?:\r?\n|\r|$)/.test(base.text);
  let left = -1;
  let leftOld = -1;
  for (let right = 0; right <= items.length; right += 1) {
    const rightOld = right === items.length ? blocks.length : stable[right];
    if (rightOld === null) continue;
    if (right > left + 1 || rightOld > leftOld + 1) {
      let from = Math.max(left, 0);
      const to = Math.min(right + 1, items.length);
      let start = leftOld <= 0 ? 0 : blocks[leftOld].start;
      const end = rightOld === blocks.length ? base.text.length : blocks[rightOld].end;
      if (unclosedYaml && start > 0) {
        const oldRun = base.text.slice(blocks[leftOld].end, blocks[rightOld]?.start);
        const changed = items.slice(left + 1, right);
        const newRun = spliceMarkdown(base.text, blocks, changed);
        if (/^---[ \t]*\r?$/m.test(oldRun) || /^---[ \t]*\r?$/m.test(newRun)) {
          start = 0;
          from = 0;
        }
      }
      while (windows.length && windows[windows.length - 1].to > from) {
        const previous = windows.pop();
        if (previous) {
          from = Math.min(from, previous.from);
          start = Math.min(start, previous.start);
        }
      }
      windows.push({ from, to, start, end });
    }
    left = right;
    leftOld = rightOld;
  }

  const assembled: MdBlock[] = [];
  let index = 0;
  let delta = 0;
  function copyUntil(end: number) {
    while (index < end) {
      const item = items[index];
      if (item?.kind !== 'keep') return false;
      assembled.push(shifted(blocks[item.oldIndex], index, delta));
      index += 1;
    }
    return true;
  }

  for (const window of windows) {
    if (!copyUntil(window.from)) return undefined;
    const fragment = spliceMarkdown(base.text, blocks, items.slice(window.from, window.to));
    const source = fragment.slice(
      window.start === 0 ? 0 : head,
      window.end === base.text.length ? fragment.length : fragment.length - tail,
    );
    const start = window.start + delta;
    if (next.slice(start, start + source.length) !== source) return undefined;
    const prefix = start === 0 ? '' : '\n';
    const parsed = splitMarkdown(prefix + source);
    if (parsed.length !== window.to - window.from) return undefined;
    for (const [indexInWindow, block] of parsed.entries()) {
      const position = window.from + indexInWindow;
      const item = items[position];
      if (block.kind !== kinds[position] || block.shape !== shapes[position]) return undefined;
      if (item.kind === 'keep' && block.source !== blocks[item.oldIndex].source) return undefined;
      assembled.push(shifted(block, position, start - prefix.length));
    }
    index = window.to;
    delta += source.length - (window.end - window.start);
  }

  return copyUntil(items.length) && assembled.length === kinds.length ? assembled : undefined;
}
