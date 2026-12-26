import type { McpUiAction } from '@conduit/workspace/conduit-mcp/ui-types';
import type { HostToWebview } from '@conduit/workspace/protocol';

/** A message that puts something in front of a person. */
export type Shown = Extract<
  HostToWebview,
  { type: 'mcp:ui' | 'openFileInEditor' | 'activateSession' }
>;

/** What a window has to be allowed, to be shown something of an agent. */
export interface Wanted {
  session: string;
  /** Files and folders it opens; a relative one is in the agent's home. */
  paths: readonly string[];
  /** Ending an agent is asked of its owner's windows only: another person's client may not do it. */
  owners?: boolean;
}

/** A window or tab on another device, over the channel it opened. */
export interface Viewer {
  person: string;
  device: string;
  owner(): boolean;
  may(wanted: Wanted): boolean;
  /** Whether that agent is what this window shows now. */
  shows(session: string): boolean;
  /** `refused` runs when the right is gone by the time the message leaves. */
  send(message: Shown, refused: () => void): void;
}

export function wantedBy(session: string, action?: McpUiAction): Wanted {
  if (action?.kind === 'closeSession') return { session: action.target, paths: [], owners: true };
  if (action?.kind === 'closeFiles')
    return { session, paths: action.paths === 'all' ? [] : action.paths };
  if (action?.kind === 'openGitHistory') return { session, paths: [action.repoRoot] };
  if (action?.kind === 'openReview') {
    const { source } = action;
    // A patch carries its own text; seeing it asks what reading its agent's folder does.
    const paths = [source.kind === 'patch' ? '.' : source.repoRoot];
    return { session, paths };
  }
  return { session, paths: [] };
}

export function wantedFor(message: Shown): Wanted {
  if (message.type === 'mcp:ui') return wantedBy(message.sessionId, message.action);
  const paths = message.type === 'openFileInEditor' ? [message.path] : [];
  return { session: message.sessionId, paths };
}

export interface Viewers {
  add(viewer: Viewer): { id: number; focus(focused: boolean): void; remove(): void };
  get(id: number): Viewer | undefined;
  /**
   * Who is shown it: the window of whoever controls that agent's terminal, else this computer's own
   * window of the agent, else the owner's on another device. Never one that may only look.
   */
  choose(wanted: Wanted): number | null;
}

export function createViewers(d: {
  now(): number;
  controller(session: string): { person: string; device: string } | null;
  /** This computer's window that owns the agent and can show it. */
  local(session: string): number | null;
  removed(id: number): void;
}): Viewers {
  const all = new Map<number, { viewer: Viewer; focused: number }>();
  // Below zero, so that none is taken for a window of this computer, or for no window (0).
  let next = -1;
  const latest = (wanted: Wanted, of: (viewer: Viewer) => boolean): number | null => {
    let best: { id: number; focused: number } | null = null;
    for (const [id, { viewer, focused }] of all) {
      if (!of(viewer) || (wanted.owners && !viewer.owner()) || !viewer.may(wanted)) continue;
      if (!best || focused >= best.focused) best = { id, focused };
    }
    return best?.id ?? null;
  };
  return {
    add(viewer) {
      const id = next--;
      let removed = false;
      return {
        id,
        focus(focused) {
          if (removed) return;
          // A window nobody has looked at yet is a window all the same.
          const before = all.get(id)?.focused ?? 0;
          all.set(id, { viewer, focused: focused ? d.now() : before });
        },
        remove() {
          if (removed) return;
          removed = true;
          if (all.delete(id)) d.removed(id);
        },
      };
    },
    get: (id) => all.get(id)?.viewer,
    choose(wanted) {
      const holder = d.controller(wanted.session);
      return (
        (holder &&
          latest(wanted, (v) => v.person === holder.person && v.device === holder.device)) ??
        d.local(wanted.session) ??
        latest(wanted, (v) => v.owner())
      );
    },
  };
}
