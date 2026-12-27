import { useCallback, useSyncExternalStore } from 'react';
import type { TableView } from './table-view';

export const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

export const among = <T>(known: readonly T[], value: unknown): value is T =>
  known.includes(value as T);

/** Null when what was kept is not a view of this table. The first column can't be hidden. */
export function parseTableView<C extends string, G extends string>(
  raw: unknown,
  columns: readonly C[],
  groups: readonly G[],
): TableView<C, G> | null {
  const { sort, group, hidden } = record(raw);
  const { column, reversed } = record(sort);
  if (
    !among(columns, column) ||
    typeof reversed !== 'boolean' ||
    !among(groups, group) ||
    !Array.isArray(hidden) ||
    !hidden.every((entry) => entry !== columns[0] && among(columns, entry))
  )
    return null;
  return { sort: { column, reversed }, group, hidden };
}

/**
 * How each page of a table is looked at, kept on this device. `parse` gets whatever was kept, and
 * answers with the default when it can't read it.
 */
export function savedViews<V>(storageKey: string, parse: (raw: unknown) => V) {
  /** What storage wouldn't take: the choice still holds until the app closes. */
  const unsaved = new Map<string, V>();
  const listeners = new Set<() => void>();
  /** The same objects until storage holds something else, as React asks. */
  let read: { raw: string | null; views: Map<string, V> } = { raw: null, views: new Map() };

  const stored = () => {
    try {
      return localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  };
  const pages = (raw: string | null) => {
    try {
      return record(JSON.parse(raw ?? 'null'));
    } catch {
      return {};
    }
  };
  function snapshot(page: string): V {
    const kept = unsaved.get(page);
    if (kept !== undefined) return kept;
    const raw = stored();
    if (raw !== read.raw) read = { raw, views: new Map() };
    let view = read.views.get(page);
    if (view === undefined) {
      view = parse(pages(raw)[page]);
      read.views.set(page, view);
    }
    return view;
  }
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }
  function save(page: string, view: V) {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ ...pages(stored()), [page]: view }));
      unsaved.delete(page);
    } catch {
      unsaved.set(page, view);
    }
    for (const listener of listeners) listener();
  }

  return function usePageView(page: string): [V, (view: V) => void] {
    const view = useSyncExternalStore(subscribe, () => snapshot(page));
    const change = useCallback((next: V) => save(page, next), [page]);
    return [view, change];
  };
}
