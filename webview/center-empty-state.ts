/**
 * The empty state is for a center with nothing to show. A remote pane counts: a fresh profile that
 * opens a linked machine's session has no local session, and the pane mounts inside EditorGroups.
 */
export function showsCenterEmptyState(
  localSessions: number,
  activeDocId: string | null,
  remoteOpen: boolean,
): boolean {
  return localSessions === 0 && activeDocId === null && !remoteOpen;
}
