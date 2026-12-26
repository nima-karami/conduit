import { AT_DESK_MS } from './control';

export type Desk = ReturnType<typeof createDesk>;

/** What happens at this computer itself. It outlives a connection: remote access can come on right after a key. */
export function createDesk() {
  let shown: ReadonlySet<string> = new Set();
  const typed = new Map<string, number>();
  return {
    /** The agents its windows show now. Returns those that weren't on screen before. */
    show(sessions: ReadonlySet<string>) {
      const added = [...sessions].filter((id) => !shown.has(id));
      shown = sessions;
      for (const id of typed.keys()) if (!sessions.has(id)) typed.delete(id);
      return added;
    },
    shows: (session: string) => shown.has(session),
    typed(session: string) {
      typed.set(session, Date.now());
    },
    /** They gave it up, so their last key says nothing any more. */
    left(session: string) {
      typed.delete(session);
    },
    /** Milliseconds since the last key, or null once that no longer means that somebody sits there. */
    lastKey(session: string) {
      const at = typed.get(session);
      const ago = at === undefined ? AT_DESK_MS : Date.now() - at;
      return ago < AT_DESK_MS ? ago : null;
    },
  };
}
