import type { HostToWebview } from '../src/protocol';
import type { ConfirmState } from './components/confirm-dialog';
import { requestHost } from './host-request';
import { SERVICE_UNAVAILABLE_COPY } from './server-unavailable';
import { pushToast } from './toast-store';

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
export type MoveSession = (sessionId: string, projectId: string | null, text: MoveText) => void;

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
      if (reply.ok) announce(`Moved ${text.session} to ${text.target}`);
      else
        announceRefusal(
          reply,
          reply.reason === 'unknown-session'
            ? `Couldn't move ${text.session}. The session is no longer open.`
            : `Couldn't move ${text.session}`,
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
