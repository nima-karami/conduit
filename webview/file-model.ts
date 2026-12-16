import * as monaco from 'monaco-editor';
import type { FileContentDTO } from '../src/protocol';
import { fileSaves } from './file-saves';
import { ensureTokenizer } from './monaco-languages';
import { fileUri } from './project-index';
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
    fileSaves.attach(doc.path, { diskContent: doc.content, readOnly: readOnlyState(doc) });
  }
  return model;
}
