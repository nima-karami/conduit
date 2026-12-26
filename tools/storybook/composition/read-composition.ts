import { components } from 'virtual:conduit-components';
import { bindings, type Fiber, roots } from './commit-hook';
import type { CompositionItem } from './events';
import { compositionIds } from './model';

const exported = new Map(
  components
    .filter(
      (entry) =>
        entry.exported && entry.id !== 'packages/client/settings/settings.tsx#SettingsProvider',
    )
    .map((entry) => [entry.id, entry]),
);
const catalogueIds = new Set(components.map(({ id }) => id));
const storyIds = new Map<string, string>();

export function indexCompositionStories(
  entries: Record<string, { id: string; type: string; importPath: string }>,
) {
  const byFile = new Map<string, string>();
  for (const entry of Object.values(entries)) {
    if (entry.type === 'story' && !byFile.has(entry.importPath)) {
      byFile.set(entry.importPath, entry.id);
    }
  }
  for (const { id, file, name } of exported.values()) {
    const folder = file.startsWith('packages/ui/')
      ? 'components/'
      : file.slice('packages/client/'.length, file.lastIndexOf('/') + 1);
    const stem = name
      .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
      .replace(/([a-z\d])([A-Z])/g, '$1-$2')
      .toLowerCase();
    const storyId = byFile.get(
      file === 'packages/client/icons.tsx'
        ? './stories/foundations/icons.stories.tsx'
        : `./stories/${folder}${stem}.stories.tsx`,
    );
    if (storyId) storyIds.set(id, storyId);
  }
}

function* descendants(first: Fiber | null, depth = 0): Generator<{ fiber: Fiber; depth: number }> {
  for (let fiber = first; fiber; fiber = fiber.sibling) {
    yield { fiber, depth };
    yield* descendants(fiber.child, depth + 1);
  }
}

function* nearestElements(first: Fiber | null): Generator<Element> {
  for (let fiber = first; fiber; fiber = fiber.sibling) {
    if (fiber.stateNode instanceof Element) yield fiber.stateNode;
    else yield* nearestElements(fiber.child);
  }
}

function* matches() {
  for (const root of roots) {
    for (const { fiber, depth } of descendants(root.current.child)) {
      const ids = compositionIds(
        bindings.get(fiber.type) ?? [],
        bindings.get(fiber.elementType) ?? [],
        catalogueIds,
      );
      for (const id of ids) yield { id, fiber, depth };
    }
  }
}

export function readRenderedComponentIds(): string[] {
  const ids = new Set<string>();
  for (const { id } of matches()) ids.add(id);
  return [...ids];
}

export function readComposition(): CompositionItem[] {
  const items = new Map<string, CompositionItem>();
  for (const { id, depth } of matches()) {
    const entry = exported.get(id);
    if (!entry) continue;
    const item = items.get(id);
    if (item) {
      item.count++;
      item.depth = Math.min(item.depth, depth);
    } else
      items.set(id, {
        id,
        name: entry.name,
        count: 1,
        depth,
        storyId: storyIds.get(id) ?? null,
      });
  }
  return [...items.values()];
}

export function compositionElements(id: string): Element[] {
  if (!exported.has(id)) return [];
  const elements = new Set<Element>();
  for (const { id: matchedId, fiber } of matches()) {
    if (matchedId === id) {
      for (const element of nearestElements(fiber.child)) elements.add(element);
    }
  }
  return [...elements];
}
