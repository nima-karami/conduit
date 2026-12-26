import { checkReturningDraft } from './returning-draft';

/** `editing-code` for tests of the app: Monaco takes half a minute to load in jsdom. */
export function fakeEditing({
  save = async (_path: string) => true,
  restoreText = (_doc: object, _kept: object): boolean => true,
  unsaved = () => [] as { path: string; baseline: string; text: string; conflict: boolean }[],
  dispose = (_path: string) => {},
  markConflict = (_path: string, _conflict: 'changed' | 'deleted') => {},
  phase = (): 'clean' | 'dirty' | 'saving' => 'dirty',
  subscribe: subscribeSaves = (_listener: () => void) => () => {},
} = {}) {
  const nothing = () => {};
  const subscribe = () => nothing;
  const disposable = () => ({ dispose: nothing });
  const saves = {
    subscribe: subscribeSaves,
    configure: nothing,
    dispose,
    markConflict,
    getStatus: () => ({ phase: phase(), edited: true, conflict: null, error: null }),
    isPartial: () => false,
    save,
    unsavedTexts: () => unsaved(),
    flushAll: async () => {},
  };
  return {
    editingCode: {
      NavKeybindings: () => null,
      fileSaves: saves,
      restoreText,
      checkReturningDraft,
      fileUri: (path: string) => path,
      monacoEditor: { setTheme: nothing, defineTheme: nothing, getModel: () => null },
      applyProjectFiles: nothing,
      expectIndexRoot: nothing,
      forgetIndexedPath: nothing,
      initLspClient: subscribe,
      moveFileBuffer: () => true,
      moveIndexedPath: nothing,
      onIndexRootEvicted: subscribe,
      planExternalChanges: () => ({ subscribe }),
      reconcileLspDocs: nothing,
      registerConduitEditorOpener: disposable,
      registerLspHoverProvider: disposable,
      registerTsNavigationProviders: () => [],
      requestTrust: nothing,
      resolveModuleOnDemand: nothing,
      retainIndexRoots: nothing,
      setActiveIndexRoots: nothing,
      setCompilerOptionsRoot: nothing,
      setDocCloser: nothing,
      setLspVisible: nothing,
      setUnresolvedResolver: nothing,
      syncLanguageFor: () => null,
      syncOpenFileTabs: nothing,
      syncSkipCause: nothing,
    },
  };
}
