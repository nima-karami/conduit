import type { FileContentDTO } from '@conduit/workspace/protocol';
import type * as monaco from 'monaco-editor';
import { ensureFileModel } from '../editor/file-model';
import { fileSaves } from '../editor/file-saves';

/** The slice of a Monaco text model the buffer uses, so tests can hand in a fake. */
export interface BufferModel {
  /** The text WITHOUT a BOM; the save store restores it on write. */
  getValue(): string;
  pushEditOperations(
    beforeCursorState: null,
    operations: { range: monaco.IRange; text: string }[],
    cursorStateComputer: () => null,
  ): unknown;
  pushStackElement(): void;
  getPositionAt(offset: number): { lineNumber: number; column: number };
  onDidChangeContent(listener: () => void): { dispose(): void };
}

export interface MarkdownBuffer {
  text(): string;
  /**
   * Writes `next` as one minimal edit (common prefix and suffix trimmed, never splitting a CRLF
   * pair or a surrogate pair) and one undo stop. Identical text is a no-op.
   */
  apply(next: string): void;
  /** Re-attaches on new disk content, so a clean buffer follows the disk and Reload lands. */
  sync(doc: FileContentDTO): void;
  /** Any model change not made by `apply`: source-view typing, reload, revert. */
  onExternal(listener: (text: string) => void): () => void;
  trigger(kind: 'editorBlur' | 'viewLeave'): void;
  /** Drops this buffer's listeners only; the model belongs to the save store. */
  dispose(): void;
}

function splitsPair(text: string, offset: number): boolean {
  const left = text.charCodeAt(offset - 1);
  const right = text.charCodeAt(offset);
  return (
    (left === 13 && right === 10) ||
    (left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff)
  );
}

export function openMarkdownBuffer(
  doc: FileContentDTO,
  model: BufferModel = ensureFileModel(doc),
): MarkdownBuffer {
  let applying = false;
  const listeners = new Set<(text: string) => void>();
  const subscription = model.onDidChangeContent(() => {
    if (applying) return;
    const text = model.getValue();
    for (const listener of listeners) listener(text);
  });

  return {
    text: () => model.getValue(),
    apply(next) {
      const current = model.getValue();
      if (current === next) return;
      let start = 0;
      const shorter = Math.min(current.length, next.length);
      while (start < shorter && current[start] === next[start]) start++;
      if (splitsPair(current, start) || splitsPair(next, start)) start--;

      let end = current.length;
      let nextEnd = next.length;
      while (end > start && nextEnd > start && current[end - 1] === next[nextEnd - 1]) {
        end--;
        nextEnd--;
      }
      if (splitsPair(current, end) || splitsPair(next, nextEnd)) {
        end++;
        nextEnd++;
      }

      const from = model.getPositionAt(start);
      const to = model.getPositionAt(end);
      const wasApplying = applying;
      applying = true;
      try {
        model.pushEditOperations(
          null,
          [
            {
              range: {
                startLineNumber: from.lineNumber,
                startColumn: from.column,
                endLineNumber: to.lineNumber,
                endColumn: to.column,
              },
              text: next.slice(start, nextEnd),
            },
          ],
          () => null,
        );
        model.pushStackElement();
      } finally {
        applying = wasApplying;
      }
    },
    sync(nextDoc) {
      ensureFileModel(nextDoc);
    },
    onExternal(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    trigger(kind) {
      fileSaves.trigger(doc.path, kind);
    },
    dispose() {
      subscription.dispose();
      listeners.clear();
    },
  };
}
