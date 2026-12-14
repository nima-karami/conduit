import { countNoun } from '../src/menu-selection';

const count = (n: number, singular: string, plural: string) =>
  countNoun(n, singular, plural).replace(String(n), n.toLocaleString());

export const LIBRARY_STR = {
  title: 'Library',
  roleCollectionsTitle: 'Library collections it can read',
  roleCollectionsHint: (machine?: string) =>
    `Collections on ${machine || 'this computer'} this role can browse, search and read.`,
  noCollectionsYet: 'No collections yet.',
  openLibrary: 'Open Settings › Library',
  intro: 'Folders and files on this computer that agents can read. Read-only, always.',
  loading: 'Loading Library…',
  unavailable: 'Library settings are available in the Conduit app.',
  savedRefreshFailed: 'Library settings were saved. Could not refresh the Library.',
  more: (n: number) => `+${n.toLocaleString()} more`,
  conflict: 'Library changed in another window. Reloaded.',
  conflictFailed: 'Library changed in another window. Could not reload.',
  retry: 'Retry',
  collections: 'Collections',
  collectionName: 'Collection name',
  addFolder: 'Add folder…',
  addFile: 'Add file…',
  check: 'Checking source…',
  confirmSource: 'Share this folder?',
  addAnyway: 'Add anyway',
  pickAnother: 'Pick another',
  duplicate: (source: string) => `Already included through ${source}.`,
  sources: (n: number) => count(n, 'source', 'sources'),
  files: (n: number) => count(n, 'file', 'files'),
  added: (n: number) => `Added ${LIBRARY_STR.files(n)}.`,
  removed: (source: string) => `Removed ${source}.`,
  undo: 'Undo',
  undoFailed: 'Could not restore the source. Wait for any current save or add the source again.',
  collectionGone: 'Could not restore the source because its collection was deleted.',
  rename: 'Rename',
  delete: 'Delete',
  deleteTitle: 'Delete collection?',
  deleteMessage: (name: string, roles: string[]) =>
    roles.length
      ? `Delete “${name}”? ${new Intl.ListFormat().format(roles)} ${roles.length === 1 ? 'loses' : 'lose'} access now.`
      : `Delete “${name}”?`,
  deleted: 'Collection deleted.',
  locate: 'Locate…',
  excludes: 'Exclude patterns, one per line',
  save: 'Save',
  cancel: 'Cancel',
  previewLoading: 'Loading preview…',
  previewEmpty: 'No files to show.',
  pickerTimeout: 'The source picker did not respond.',
};
