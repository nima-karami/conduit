import type { PaletteSearch } from './command-palette';

/** For a bar that is asked nothing of machines: no machines, and nothing to open. */
export const NO_SEARCH: PaletteSearch = {
  machines: [],
  find: () => Promise.reject(new Error('nothing to search')),
  openFile: () => {},
  openTerminal: () => {},
  openInFiles: () => {},
};
