import { CLI_DISPLAY_NAME } from '@conduit/workspace/conduit-mcp/install-types';
import type { PolicyEditResult, PolicyUiState } from '@conduit/workspace/conduit-mcp/policy-types';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ModalLayer } from '../components/modal-layer';
import { useFocusTrap } from '../overlays/use-focus-trap';
import { offeredReviews, type UpgradeSessions } from './upgrade-notice';

export function PermissionsUpgradeDialog({
  migration,
  editToken,
  acknowledge,
  sessions,
  onReview,
  onReviewSession,
  onDone,
}: {
  migration: NonNullable<PolicyUiState['migration']>;
  editToken: string;
  acknowledge(token: string): Promise<PolicyEditResult | null>;
  sessions: UpgradeSessions;
  onReview(): void;
  onReviewSession(sessionId: string): void;
  onDone(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const { restoreFocus } = useFocusTrap(ref);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (busy) ref.current?.focus();
    else doneRef.current?.focus();
  }, [busy]);
  const done = async () => {
    if (busy) return;
    setBusy(true);
    const result = await acknowledge(editToken);
    setBusy(false);
    if (!result?.ok) {
      setError('Could not save your acknowledgement. Please try again.');
      return;
    }
    onDone();
    requestAnimationFrame(restoreFocus);
  };
  const offers = new Set(offeredReviews(migration, sessions));
  const role = (profileId: 'lead' | 'worker', exceptions: number, onScreenOnly: boolean) =>
    [
      profileId === 'lead' ? 'Lead' : 'Worker',
      exceptions ? `+ ${exceptions} ${exceptions === 1 ? 'exception' : 'exceptions'}` : '',
      onScreenOnly ? '· only while on screen' : '',
    ]
      .filter(Boolean)
      .join(' ');
  const reviewOffer = (id: string) => (
    <button
      className="btn btn--sm"
      type="button"
      disabled={busy}
      onClick={() => onReviewSession(id)}
    >
      Review on-screen limit
    </button>
  );
  const summary = migration.summary ?? [];
  return (
    <ModalLayer pops onDismiss={() => {}}>
      <div
        ref={ref}
        className="modal modal--upgrade"
        role="dialog"
        aria-modal
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="modal__head">
          <span id={titleId} className="modal__title">
            Permissions have a new home
          </span>
        </div>
        <div className="modal__body permissions-upgrade__body">
          <table className="permissions-upgrade__table">
            <thead>
              <tr>
                <th scope="col">Agents</th>
                <th scope="col">Role</th>
              </tr>
            </thead>
            <tbody>
              {summary.map(({ point, profileId, exceptions, onScreenOnly }) => {
                const sessionId = point.kind === 'session' ? point.sessionId : null;
                const name =
                  point.kind === 'default'
                    ? 'All agents'
                    : point.kind === 'cli'
                      ? point.cli === 'agent'
                        ? 'Agent'
                        : CLI_DISPLAY_NAME[point.cli]
                      : (sessions[point.sessionId]?.name ?? 'Session');
                return (
                  <tr
                    key={
                      sessionId
                        ? `session:${sessionId}`
                        : point.kind === 'cli'
                          ? point.cli
                          : 'default'
                    }
                  >
                    <th scope="row">{name}</th>
                    <td>
                      {role(profileId, exceptions, onScreenOnly)}
                      {sessionId !== null && offers.has(sessionId) && reviewOffer(sessionId)}
                    </td>
                  </tr>
                );
              })}
              {[...offers]
                .filter(
                  (id) =>
                    !summary.some(
                      ({ point }) => point.kind === 'session' && point.sessionId === id,
                    ),
                )
                .map((id) => (
                  <tr key={`session:${id}`}>
                    <th scope="row">{sessions[id].name}</th>
                    <td>
                      {role('lead', 0, true)}
                      {reviewOffer(id)}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
          {error && <p role="alert">{error}</p>}
        </div>
        <div className="modal__foot modal__foot--end">
          <div className="modal__actions">
            <button type="button" className="btn" disabled={busy} onClick={onReview}>
              Review in Settings
            </button>
            <button
              type="button"
              className="btn btn--primary"
              ref={doneRef}
              disabled={busy}
              onClick={() => void done()}
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </ModalLayer>
  );
}
