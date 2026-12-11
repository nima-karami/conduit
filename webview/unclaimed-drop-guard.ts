import { isPendingNativeFileDrag, matchNativeFileDrop } from './native-file-drag';

const isFilesDrag = (e: Event): e is DragEvent =>
  !!(e as DragEvent).dataTransfer?.types.includes('Files');

function editableTextField(
  target: EventTarget | null,
): HTMLInputElement | HTMLTextAreaElement | null {
  if (target instanceof HTMLInputElement) {
    if (!['text', 'search', 'url', 'tel', 'email'].includes(target.type)) return null;
  } else if (!(target instanceof HTMLTextAreaElement)) {
    return null;
  }
  return target.disabled || target.readOnly ? null : target;
}

/** Capture lets an inner target claim the drag, including a tree row that stops propagation.
 * Bubble lets the guard handle an otherwise unclaimed drop before Chromium navigates. */
export function installUnclaimedDropGuard(
  target: Pick<Window, 'addEventListener' | 'removeEventListener'>,
): () => void {
  const onDragOver = (e: Event) => {
    if (!isFilesDrag(e) || !e.dataTransfer) return;
    e.preventDefault();
    const textDrop = isPendingNativeFileDrag(e.dataTransfer) && editableTextField(e.target);
    e.dataTransfer.dropEffect = textDrop ? 'copy' : 'none';
  };
  const onDrop = (e: Event) => {
    if (!isFilesDrag(e) || e.defaultPrevented || !e.dataTransfer) return;
    e.preventDefault();
    const field = editableTextField(e.target);
    const drag = field && matchNativeFileDrop(e.dataTransfer);
    if (!field || !drag) return;
    field.focus();
    // Chromium's edit command fires input for controlled fields and keeps native undo behavior.
    field.ownerDocument.execCommand('insertText', false, drag.paths.join('\n'));
  };
  target.addEventListener('dragover', onDragOver, true);
  target.addEventListener('drop', onDrop);
  return () => {
    target.removeEventListener('dragover', onDragOver, true);
    target.removeEventListener('drop', onDrop);
  };
}
