import type * as monaco from 'monaco-editor';
import type { FileContentDTO } from '../src/protocol';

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

export function openMarkdownBuffer(_doc: FileContentDTO, _model?: BufferModel): MarkdownBuffer {
  throw new Error('not built: openMarkdownBuffer (plan Slice 3, Task 3.2)');
}
