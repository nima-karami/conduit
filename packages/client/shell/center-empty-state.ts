/** The empty state is for a center with nothing to show. */
export function showsCenterEmptyState(localSessions: number, activeDocId: string | null): boolean {
  return localSessions === 0 && activeDocId === null;
}
