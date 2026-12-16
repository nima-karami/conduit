import type * as monaco from 'monaco-editor';
import type { FileContentDTO } from '../src/protocol';

/**
 * The local file's Monaco model, created or reused, with the save store attached: the one buffer
 * both the source view and the rendered markdown editor write into (plan 2026-12-16 Contracts).
 */
export function ensureFileModel(_doc: FileContentDTO): monaco.editor.ITextModel {
  throw new Error('not built: ensureFileModel (plan Slice 3, Task 3.1)');
}
