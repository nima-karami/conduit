import type { CompositionItem, CompositionSubscription } from './events';

export function createCompositionSubscription() {
  let current: CompositionSubscription | undefined;
  let previous: string | undefined;

  const isActive = (storyId: string | undefined) =>
    current?.storyId === storyId && current !== undefined;

  return {
    update(storyId: string | undefined, request: CompositionSubscription) {
      if (storyId !== request.storyId) return;
      if (!request.active || !isActive(storyId)) previous = undefined;
      current = request.active ? request : undefined;
    },
    isActive,
    outline(storyId: string | undefined) {
      return isActive(storyId) ? (current?.id ?? null) : null;
    },
    changed(storyId: string | undefined, items: CompositionItem[]) {
      if (!isActive(storyId)) return false;
      const snapshot = JSON.stringify(items);
      if (snapshot === previous) return false;
      previous = snapshot;
      return true;
    },
  };
}
