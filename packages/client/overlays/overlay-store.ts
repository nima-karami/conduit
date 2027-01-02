import {
  type OverlayEntry,
  type OverlayKind,
  pushOverlay,
  removeOverlay,
  topOverlay,
} from '../workbench/overlay-stack';

export type { OverlayEntry, OverlayKind };

type Listener = () => void;

let idCounter = 0;
let stack: OverlayEntry[] = [];
/** Where the next overlay goes, when it takes over from one that is already open. */
let place: { at: number; taken?: number } | null = null;
const dismissCallbacks = new Map<number, () => void>();
const listeners = new Set<Listener>();

function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return;
  if (stack.length === 0) return;
  // An active field draft owns Escape before the page that contains it.
  if (e.target instanceof HTMLElement && e.target.hasAttribute('data-field-escape')) return;
  e.stopPropagation();
  e.preventDefault();
  dismissTopOverlay();
}

/**
 * Asks the top overlay to dismiss itself, as Escape does. False only when none is open: an overlay
 * that refuses still owns the request, so a caller must not go on to close what is behind it.
 */
export function dismissTopOverlay(): boolean {
  const top = topOverlay(stack);
  if (!top) return false;
  dismissCallbacks.get(top.id)?.();
  return true;
}

function notify(): void {
  for (const l of listeners) l();
}

export function nextOverlayId(): number {
  idCounter += 1;
  return idCounter;
}

/** Installs the window listener on 0→1. */
export function registerOverlay(
  id: number,
  kind: OverlayKind,
  onDismiss: () => void,
  opensMore = false,
): void {
  dismissCallbacks.set(id, onDismiss);
  const wasEmpty = stack.length === 0;
  if (place && place.taken === undefined) {
    place.taken = id;
    stack = stack.toSpliced(place.at, 0, { id, kind, ...(opensMore && { opensMore }) });
    if (wasEmpty) window.addEventListener('keydown', onKeydown, true);
    notify();
    return;
  }
  // Commit the push first: a callback invoked below (synchronously) may itself register or
  // unregister, and must see the modal already on the stack rather than a half-applied push.
  const { stack: nextStack, dismissed } = pushOverlay(stack, {
    id,
    kind,
    ...(opensMore && { opensMore }),
  });
  stack = nextStack;
  if (wasEmpty) window.addEventListener('keydown', onKeydown, true);
  notify();
  // Snapshot before invoking: a callback may mutate dismissCallbacks (e.g. unregister a sibling
  // also in `dismissed`), which must not stop the others in this batch from firing.
  const callbacks = dismissed.map((dismissedId) => dismissCallbacks.get(dismissedId));
  for (const cb of callbacks) cb?.();
}

/** Removes the window listener on 1→0. */
export function unregisterOverlay(id: number): void {
  dismissCallbacks.delete(id);
  stack = removeOverlay(stack, id);
  notify();
  if (stack.length === 0) window.removeEventListener('keydown', onKeydown, true);
}

/**
 * Runs `draw`, which replaces the overlay `id` by another. The new one keeps its place, below what was
 * opened since. Returns the id of the new one.
 */
export function registeredInPlaceOf(id: number, draw: () => void): number | undefined {
  const at = stack.findIndex((entry) => entry.id === id);
  if (at === -1) {
    draw();
    return undefined;
  }
  const mine: NonNullable<typeof place> = { at };
  place = mine;
  try {
    draw();
  } finally {
    place = null;
  }
  return mine.taken;
}

/** Once, when nothing lies above the overlay any more. Never, if it is closed before that. */
export function whenOnTop(id: number, then: () => void): void {
  const off = subscribeOverlays(() => {
    const open = stack.some((entry) => entry.id === id);
    if (open && topOverlay(stack)?.id !== id) return;
    off();
    // The one above is still being taken away, and the focus with it.
    if (open) queueMicrotask(then);
  });
}

export function subscribeOverlays(cb: Listener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function getOverlays(): readonly OverlayEntry[] {
  return stack;
}
