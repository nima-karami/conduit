import type { Project } from '../src/types';
import type { ConfirmState } from './components/confirm-dialog';
import { requestHost } from './host-request';
import { SERVICE_UNAVAILABLE_COPY } from './server-unavailable';

// The live region's text for mf-sidebar spec AC 14. One module so every surface that moves or
// deletes a project announces through the same polite region in the sidebar.

const ZWSP = '\u200b';

let snapshot = '';
const listeners = new Set<() => void>();
const pendingDeletes = new Map<string, { name: string; at: number }>();
// A refused delete (store unavailable) gets no reply, so a pending entry that outlives this is
// dropped — otherwise a later delete of the same id from another window would be announced here.
const PENDING_DELETE_MS = 10_000;

function announce(text: string): void {
  // A live region only speaks on a change, so a repeat differs by a zero-width space.
  snapshot = snapshot === text ? text + ZWSP : text;
  for (const cb of listeners) cb();
}

type MoveText = { session: string; target: string };
export type MoveSession = (sessionId: string, projectId: string | null, text: MoveText) => void;

export const projectAnnouncer = {
  /** Pending until the id leaves `state.projects`: the delete is host-owned, not optimistic. */
  noteDelete(projectId: string, name: string): void {
    pendingDeletes.set(projectId, { name, at: Date.now() });
  },
  observeProjects(projects: readonly Project[]): void {
    const now = Date.now();
    for (const [id, { name, at }] of pendingDeletes) {
      // A refused delete gets no reply, so age out first or a later delete from another window is announced here.
      if (now - at > PENDING_DELETE_MS) {
        pendingDeletes.delete(id);
        continue;
      }
      if (projects.some((p) => p.id === id)) continue;
      pendingDeletes.delete(id);
      announce(`Deleted ${name}`);
    }
  },
  /** Posts the move and announces the host's answer; a timeout says nothing, since the rail
   *  shows the truth either way. */
  moveSession(
    sessionId: string,
    projectId: string | null,
    text: MoveText,
    showConfirm: (state: ConfirmState) => void,
  ): void {
    const attempt = async (confirmedGains: string[]) => {
      const reply = await requestHost(
        (requestId) => ({
          type: 'session:setProject',
          sessionId,
          projectId,
          requestId,
          confirmedGains,
        }),
        ['session:opResult'],
        10_000,
      );
      if (!reply) return;
      if (reply.reason === 'needs_confirmation' && reply.gains?.length) {
        const names = new Intl.ListFormat().format(reply.gains.map((gain) => gain.name));
        const ids = reply.gains.map((gain) => gain.linkId);
        showConfirm({
          title: `Move to “${text.target}”?`,
          message: `${names} will be able to message it.`,
          confirmLabel: 'Move',
          focusCancel: true,
          onConfirm: () => void attempt(ids),
        });
        return;
      }
      announce(
        reply.message ??
          (reply.reason === 'server-unavailable'
            ? SERVICE_UNAVAILABLE_COPY
            : reply.ok
              ? `Moved ${text.session} to ${text.target}`
              : `Couldn't move ${text.session}`),
      );
    };
    void attempt([]);
  },
  subscribe(cb: () => void): () => void {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  },
  getSnapshot(): string {
    return snapshot;
  },
};
