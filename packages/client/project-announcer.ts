import { split } from '@conduit/workspace/contracts/machine-id';
import type { PlacementConfirm } from '@conduit/workspace/placement';
import type { HostToWebview } from '@conduit/workspace/protocol';
import type { Project } from '@conduit/workspace/types';
import type { ConfirmState } from './components/confirm-dialog';
import { requestHost } from './host-request';
import { placementPrompt } from './new-session/placement-confirm';
import { pushToast } from './overlays/toast-store';
import { SERVICE_UNAVAILABLE_COPY } from './shell/server-unavailable';

// The live region's text for mf-sidebar spec AC 14. One module so every surface that moves or
// deletes a project announces through the same polite region in the sidebar.

const ZWSP = '\u200b';

let snapshot = '';
const listeners = new Set<() => void>();

function announce(text: string): void {
  // A live region only speaks on a change, so a repeat differs by a zero-width space.
  snapshot = snapshot === text ? text + ZWSP : text;
  for (const cb of listeners) cb();
}

function announceRefusal(
  reply: Extract<HostToWebview, { type: 'session:opResult' }>,
  fallback: string,
): void {
  const message =
    reply.reason === 'server-unavailable' ? SERVICE_UNAVAILABLE_COPY : (reply.message ?? fallback);
  announce(message);
  pushToast({ message, variant: 'error' });
}

type MoveText = { session: string; target: string };
/** Null is no space. The engine of another machine looks for its own copy of a Cloud space. */
type MoveTarget = string | null | { readonly space: string };
export type MoveSession = (sessionId: string, to: MoveTarget, text: MoveText) => void;

export function moveToProject(
  move: MoveSession,
  sessionId: string,
  projectId: string | null,
  projects: readonly Project[],
  text: MoveText,
): void {
  if (projectId === null || split(sessionId).machine === null) {
    move(sessionId, projectId, text);
    return;
  }
  const space = projects.find(({ id }) => id === projectId)?.space;
  if (space) move(sessionId, { space }, text);
  else {
    const message = `“${text.target}” hasn't synced to the Cloud yet.`;
    announce(message);
    pushToast({ message, variant: 'error' });
  }
}

export const projectAnnouncer = {
  async deleteSpace(id: string, name: string): Promise<void> {
    const reply = await requestHost(
      (requestId) => ({ type: 'project:delete', id, requestId }),
      ['session:opResult'],
      10_000,
    );
    if (!reply) return;
    if (reply.ok) announce(`Deleted ${name}`);
    else announceRefusal(reply, "Couldn't delete the space.");
  },
  /** Posts the move and announces the host's answer; a timeout says nothing, since the rail
   *  shows the truth either way. */
  moveSession(
    sessionId: string,
    to: MoveTarget,
    text: MoveText,
    showConfirm: (state: ConfirmState) => void,
  ): void {
    const attempt = async (confirm: PlacementConfirm) => {
      const reply = await requestHost(
        (requestId) => ({
          type: 'session:setProject',
          sessionId,
          ...(typeof to === 'object' && to ? { projectId: null, ...to } : { projectId: to }),
          requestId,
          confirmedGains: confirm.guests,
          confirmedRules: confirm.rules,
        }),
        ['session:opResult'],
        10_000,
      );
      if (!reply) return;
      if (reply.reason === 'needs_confirmation') {
        const prompt = placementPrompt(
          {
            reason: reply.reason,
            gains: reply.gains ?? [],
            rules: reply.rules ?? [],
          },
          text.session,
          text.target,
        );
        showConfirm({
          title: prompt.title,
          message: prompt.message,
          viewers: prompt.viewers,
          confirmLabel: 'Move',
          focusCancel: true,
          onConfirm: () => void attempt(prompt.confirm),
        });
        return;
      }
      if (reply.ok) announce(`Moved ${text.session} to ${text.target}`);
      else
        announceRefusal(
          reply,
          reply.reason === 'unknown-session'
            ? `Couldn't move ${text.session}. The session is no longer open.`
            : `Couldn't move ${text.session}`,
        );
    };
    void attempt({ guests: [], rules: [] });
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
