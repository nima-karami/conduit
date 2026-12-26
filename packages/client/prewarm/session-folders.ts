import type { Session } from '@conduit/workspace/types';

type Folders = Pick<Session, 'id' | 'home' | 'roots'>;

export const foldersOf = ({ home, roots }: Omit<Folders, 'id'>) => [home, ...roots];

/** The folders that go when this session does: no other listed one has them. */
export function foldersOnlyOf(sessions: readonly Folders[], id: string): Set<string> {
  const others = new Set(sessions.filter((s) => s.id !== id).flatMap(foldersOf));
  const own = sessions.find((s) => s.id === id);
  return new Set(own ? foldersOf(own).filter((root) => !others.has(root)) : []);
}
