import { components } from 'virtual:conduit-components';
import { bindings, type Fiber, roots } from './commit-hook';
import type { CompositionItem } from './events';
import { compositionIds } from './model';

const exported = new Map(
  components
    .filter((entry) => entry.exported && entry.id !== 'webview/settings.tsx#SettingsProvider')
    .map((entry) => [entry.id, entry]),
);
const exportedIds = new Set(exported.keys());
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
    const folder = file.slice('webview/'.length, file.lastIndexOf('/') + 1);
    const stem = name
      .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
      .replace(/([a-z\d])([A-Z])/g, '$1-$2')
      .toLowerCase();
    const storyId = byFile.get(
      file === 'webview/icons.tsx'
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
        exportedIds,
      );
      for (const id of ids) {
        const entry = exported.get(id);
        if (entry) yield { entry, fiber, depth };
      }
    }
  }
}

export function readComposition(): CompositionItem[] {
  const items = new Map<string, CompositionItem>();
  for (const { entry, depth } of matches()) {
    const item = items.get(entry.id);
    if (item) {
      item.count++;
      item.depth = Math.min(item.depth, depth);
    } else
      items.set(entry.id, {
        id: entry.id,
        name: entry.name,
        count: 1,
        depth,
        storyId: storyIds.get(entry.id) ?? null,
      });
  }
  return [...items.values()];
}

export function compositionElements(id: string): Element[] {
  const elements = new Set<Element>();
  for (const { entry, fiber } of matches()) {
    if (entry.id === id) {
      for (const element of nearestElements(fiber.child)) elements.add(element);
    }
  }
  return [...elements];
}
