/**
 * Pure state machine for the terminal find bar (L4 — terminal ergonomics).
 *
 * Owns only UI state (open, query, last nav direction); the overlay
 * (`term-search-bar.tsx`) binds it to xterm's `SearchAddon`. Match results live
 * in the addon, not here — there is no count to track.
 */

export interface TermSearchState {
  open: boolean;
  /** Current search query (preserved while the bar stays open). */
  query: string;
  /** Last navigation the user asked for — drives which addon call the shell makes. */
  direction: 'next' | 'prev';
  /** Set for a match a search of the machine asked for; the typed search has no such toggle. */
  matchCase?: boolean;
  /** That match is already selected, or isn't in this terminal: the addon must not move from it. */
  shown?: 'found' | 'missing';
}

export type TermSearchAction =
  | { type: 'open' }
  | { type: 'close' }
  | { type: 'show'; query: string; matchCase?: boolean; found: boolean }
  | { type: 'setQuery'; query: string }
  | { type: 'next' }
  | { type: 'prev' };

export const initialTermSearchState: TermSearchState = {
  open: false,
  query: '',
  direction: 'next',
};

/**
 * Advance the find-bar state.
 *
 * - `open` PRESERVES any existing query (re-opening keeps your last search).
 * - `close` resets the query (a fresh open after dismissal starts clean).
 * - `setQuery` resets direction to `next` (typing restarts a forward search).
 * - `next` / `prev` set direction only, and are no-ops on an empty query.
 * - `show` opens on a match already dealt with; typing or stepping searches from there again.
 */
export function termSearchReducer(
  state: TermSearchState,
  action: TermSearchAction,
): TermSearchState {
  switch (action.type) {
    case 'open':
      return { ...state, open: true };
    case 'close':
      return { ...initialTermSearchState };
    case 'show':
      return {
        open: true,
        query: action.query,
        direction: 'next',
        matchCase: action.matchCase,
        shown: action.found ? 'found' : 'missing',
      };
    case 'setQuery':
      return { open: state.open, query: action.query, direction: 'next' };
    case 'next':
      if (!state.query) return state;
      return { ...state, direction: 'next', shown: undefined };
    case 'prev':
      if (!state.query) return state;
      return { ...state, direction: 'prev', shown: undefined };
    default:
      return state;
  }
}
