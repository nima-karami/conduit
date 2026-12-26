import '../monaco/monaco-setup';
import { editor as monacoEditor } from 'monaco-editor';
import { registerLspHoverProvider } from '../language-tools/lsp-nav';
import {
  initLspClient,
  reconcileLspDocs,
  requestTrust,
  setLspVisible,
  syncLanguageFor,
  syncSkipCause,
} from '../language-tools/lsp-sync';
import { resolveModuleOnDemand } from '../language-tools/resolve-module';
import { registerTsNavigationProviders, setUnresolvedResolver } from '../language-tools/ts-nav';
import {
  applyProjectFiles,
  expectIndexRoot,
  forgetIndexedPath,
  moveIndexedPath,
  onIndexRootEvicted,
  retainIndexRoots,
  setActiveIndexRoots,
  setCompilerOptionsRoot,
} from '../language-tools/ts-project';
import { syncOpenFileTabs } from '../monaco/idle-models';
import { useMonacoNavKeybindings } from '../monaco/monaco-nav-keybindings';
import { registerConduitEditorOpener } from '../monaco/monaco-opener';
import { planExternalChanges } from '../plans/plan-store';
import { fileUri } from '../project-index';
import { restoreText } from './file-model';
import { fileSaves, moveFileBuffer, setDocCloser } from './file-saves';
import { checkReturningDraft } from './returning-draft';

// Everything of Monaco that lives as long as the window, not as long as one open file.

function NavKeybindings({
  shortcuts,
}: {
  shortcuts: Parameters<typeof useMonacoNavKeybindings>[0];
}) {
  useMonacoNavKeybindings(shortcuts);
  return null;
}

// One value, so the whole of what is downloaded is named where it is taken.
export const editingCode = {
  registerLspHoverProvider,
  initLspClient,
  reconcileLspDocs,
  requestTrust,
  setLspVisible,
  syncLanguageFor,
  syncSkipCause,
  resolveModuleOnDemand,
  registerTsNavigationProviders,
  setUnresolvedResolver,
  applyProjectFiles,
  expectIndexRoot,
  forgetIndexedPath,
  moveIndexedPath,
  onIndexRootEvicted,
  retainIndexRoots,
  setActiveIndexRoots,
  setCompilerOptionsRoot,
  syncOpenFileTabs,
  registerConduitEditorOpener,
  planExternalChanges,
  fileUri,
  restoreText,
  fileSaves,
  moveFileBuffer,
  setDocCloser,
  checkReturningDraft,
  monacoEditor,
  NavKeybindings,
};
