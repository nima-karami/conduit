import { FILE_GONE } from '@conduit/workspace/file-gone';
import type { FileContentDTO } from '@conduit/workspace/protocol';
import * as monaco from 'monaco-editor';
import { ensureTokenizer } from '../monaco/monaco-languages';
import { fileUri } from '../project-index';
import { fileSaves } from './file-saves';
import type { UnsavedText } from './kept-text';
import { readOnlyState } from './read-only-doc';

/**
 * The local file's Monaco model, created or reused, with the save store attached: the one buffer
 * both the source view and the rendered markdown editor write into (plan 2026-12-16 Contracts).
 */
export function ensureFileModel(doc: FileContentDTO): monaco.editor.ITextModel {
  ensureTokenizer(doc.language);
  const uri = fileUri(doc.path);
  const existing = monaco.editor.getModel(uri);
  const model =
    existing ?? monaco.editor.createModel(doc.binary ? '' : doc.content, doc.language, uri);
  // Monaco's LibFiles.getOrCreateModel hardcodes TypeScript for navigation targets.
  if (existing && !doc.binary && existing.getLanguageId() !== doc.language)
    monaco.editor.setModelLanguage(existing, doc.language);
  if (!doc.binary) {
    fileSaves.attach(doc.path, {
      diskContent: doc.content,
      hash: doc.hash,
      readOnly: readOnlyState(doc),
    });
  }
  return model;
}

/**
 * Puts text from before a sign-in into its file's buffer, as unsaved work. What happened to the
 * file meanwhile is a conflict, so nothing is overwritten unasked. False when the file takes no text.
 */
export function restoreText(
  doc: FileContentDTO,
  { baseline, text, conflict }: Pick<UnsavedText, 'baseline' | 'text' | 'conflict'>,
): boolean {
  const gone = doc.error === FILE_GONE;
  if (doc.binary || readOnlyState(doc) || (doc.error !== undefined && !gone)) return false;
  ensureFileModel(doc).setValue(text);
  if (gone) fileSaves.markConflict(doc.path, 'deleted');
  else if ((conflict || doc.content !== baseline) && doc.content !== text)
    fileSaves.markConflict(doc.path, 'changed', doc.hash);
  return true;
}
