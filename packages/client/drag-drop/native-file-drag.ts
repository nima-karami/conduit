import { platformFromNavigator } from '@conduit/workspace/workbench/drag-out-policy';
import { pathForDroppedFile, post, subscribe } from '../bridge';
import { pushToast } from '../overlays/toast-store';

interface NativeFileDrag {
  id: string;
  paths: string[];
  grabbedPath: string;
  acceptedPaths?: string[];
  returned?: boolean;
  clearHighlight(): void;
}

let active: NativeFileDrag | undefined;
let sequence = 0;

function clearDrag() {
  const ended = active;
  active = undefined;
  ended?.clearHighlight();
}

export function startNativeFileDrag(
  sessionId: string,
  paths: string[],
  grabbedPath: string,
  clearHighlight: () => void,
): void {
  clearDrag();
  const id = String(++sequence);
  active = { id, paths, grabbedPath, clearHighlight };
  post({ type: 'fs:startNativeDrag', dragId: id, sessionId, paths });
}

export function sameNativeDragPaths(
  expected: readonly string[],
  actual: readonly string[],
  windows: boolean,
): boolean {
  if (expected.length === 0 || expected.length !== actual.length) return false;
  const key = (path: string) => (windows ? path.replaceAll('\\', '/').toLowerCase() : path);
  const remaining = new Set(expected.map(key));
  return actual.every((p) => remaining.delete(key(p))) && remaining.size === 0;
}

export function isPendingNativeFileDrag(data: DataTransfer): boolean {
  return active?.acceptedPaths !== undefined && data.types.includes('Files');
}

export function matchNativeFileDrop(data: DataTransfer): NativeFileDrag | undefined {
  if (!active?.acceptedPaths || !data.types.includes('Files')) return;
  const paths = Array.from(data.files, pathForDroppedFile);
  if (
    sameNativeDragPaths(
      active.acceptedPaths,
      paths,
      platformFromNavigator(navigator.platform) === 'win32',
    )
  ) {
    return active;
  }
}

export function installNativeFileDrag(window: Window): () => void {
  const unsubscribe = subscribe((msg) => {
    if (!active || msg.type !== 'fs:nativeDragState' || msg.dragId !== active.id) return;
    if (msg.phase === 'started') active.acceptedPaths = msg.paths;
    else if (msg.phase === 'refused') {
      clearDrag();
      pushToast({
        variant: 'error',
        message:
          msg.reason === 'busy'
            ? 'Finish the current file drag, then try again.'
            : msg.reason === 'failed'
              ? 'Could not start the file drag. Try again.'
              : 'Could not drag the selected files. Check that they still exist in this session’s folders.',
      });
    } else {
      // Windows can return before Chromium dispatches the drop already inside the window.
      active.returned = true;
      active.clearHighlight();
    }
  });
  const onDrop = (event: DragEvent) => {
    if (!active || !event.dataTransfer?.types.includes('Files')) return;
    const drag = active;
    // A trusted drop may run a microtask checkpoint between capture and target listeners.
    setTimeout(() => {
      if (active === drag) clearDrag();
    }, 0);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (active?.acceptedPaths && event.buttons === 0) clearDrag();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') clearDrag();
  };
  const crossesWindow = (event: DragEvent) =>
    !(event.relatedTarget instanceof Node && window.document.contains(event.relatedTarget));
  const onDragLeave = (event: DragEvent) => {
    if (
      crossesWindow(event) ||
      event.clientX < 0 ||
      event.clientY < 0 ||
      event.clientX >= window.innerWidth ||
      event.clientY >= window.innerHeight
    )
      clearDrag();
  };
  const onDragEnter = (event: DragEvent) => {
    if (active?.returned && crossesWindow(event)) clearDrag();
  };
  window.addEventListener('dragleave', onDragLeave, true);
  window.addEventListener('dragenter', onDragEnter, true);
  window.addEventListener('drop', onDrop, true);
  window.addEventListener('pointerdown', clearDrag, true);
  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('keydown', onKeyDown, true);
  return () => {
    clearDrag();
    unsubscribe();
    window.removeEventListener('dragleave', onDragLeave, true);
    window.removeEventListener('dragenter', onDragEnter, true);
    window.removeEventListener('drop', onDrop, true);
    window.removeEventListener('pointerdown', clearDrag, true);
    window.removeEventListener('pointermove', onPointerMove, true);
    window.removeEventListener('keydown', onKeyDown, true);
  };
}
