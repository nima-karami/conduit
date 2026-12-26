import type { CompositionItem } from './events';

export function compositionIds(
  type: readonly string[],
  elementType: readonly string[],
  exported: ReadonlySet<string>,
) {
  return [...new Set([...type, ...elementType])].filter((id) => exported.has(id));
}

export function filterComposition(items: CompositionItem[], filter: string) {
  const query = filter.trim().toLowerCase();
  return items
    .filter(({ name }) => name.toLowerCase().includes(query))
    .sort(
      (a, b) =>
        Number(a.id.startsWith('packages/client/icons.tsx#')) -
          Number(b.id.startsWith('packages/client/icons.tsx#')) || a.depth - b.depth,
    );
}

interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function visibleOutline(
  bounds: Bounds,
  clip: Bounds,
  clipX: boolean,
  clipY: boolean,
): Bounds | null {
  const left = clipX ? Math.max(bounds.left, clip.left) : bounds.left;
  const right = clipX ? Math.min(bounds.right, clip.right) : bounds.right;
  const top = clipY ? Math.max(bounds.top, clip.top) : bounds.top;
  const bottom = clipY ? Math.min(bounds.bottom, clip.bottom) : bounds.bottom;
  return right > left && bottom > top ? { left, right, top, bottom } : null;
}
