import type { ActivityEntry } from '@conduit/workspace/conduit-mcp/activity-log';
import type { PolicyUiState } from '@conduit/workspace/conduit-mcp/policy-types';
import type { CodexPostureView } from '@conduit/workspace/contracts/native-launch';
import type { Session } from '@conduit/workspace/types';
import { useEffect, useId, useRef, useState } from 'react';
import { subscribe } from '../bridge';
import { IconWorking } from '../loading/loading';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { useMovingRows } from '../motion/moving-rows';
import { PermissionStoreNotice } from './permission-store-notice';
import { SessionPermissionActivity } from './session-permission-activity';
import { describeExceptionScope } from './session-permission-exceptions';
import { SessionPermissionsNative } from './session-permissions-native';

const rowKeyOf = (element: HTMLElement) => element.dataset.row ?? null;

const ACTIVE_GRANTS_HINT = 'Grants apply when their scope matches. Other restrictions still apply.';

export type OpenSessionActivity = (
  sessionId: string,
  item?: Pick<ActivityEntry, 'id' | 'at'>,
) => void;

export function SessionActiveGrants({
  sessionId,
  policy,
  readOnly,
  revokeGrant,
  compact = false,
}: {
  sessionId: string;
  policy: PolicyUiState;
  readOnly: boolean;
  revokeGrant: ConduitMcpApi['revokeGrant'];
  compact?: boolean;
}) {
  const [revoking, setRevoking] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const hintId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const removing = useMovingRows(sectionRef, null, rowKeyOf, false, 'li[data-row]');
  const cli = policy.sessions[sessionId]?.launchedCli;
  const grants = policy.grants.filter(
    (grant) =>
      grant.state === 'active' &&
      (grant.expiresAt === null || Date.parse(grant.expiresAt) > Date.now()) &&
      ((grant.who.kind === 'session' && grant.who.sessionId === sessionId) ||
        (grant.who.kind === 'cli' && grant.who.cli === cli)),
  );
  const revoke = async (id: string) => {
    removing(id);
    setRevoking(id);
    setError(false);
    try {
      setError(!(await revokeGrant(id)));
    } catch {
      setError(true);
    } finally {
      setRevoking(null);
    }
  };

  return (
    <section
      ref={sectionRef}
      className="permissions-stack permissions-stack--grants"
      aria-label="Active grants"
    >
      <h4
        className={compact ? 'permission-agent-heading' : 'permissions-agents-drawer__canhead'}
        title={ACTIVE_GRANTS_HINT}
        aria-describedby={hintId}
      >
        Active grants{!compact && ` · ${grants.length}`}
      </h4>
      <span id={hintId} className="sr-only">
        {ACTIVE_GRANTS_HINT}
      </span>
      {grants.length === 0 ? (
        <p>None</p>
      ) : (
        <ul className="permissions-agents-drawer__changes">
          {grants.map((grant) => (
            <li key={grant.id} data-row={grant.id} className="permissions-agents-drawer__change">
              <div>
                <code>{grant.tool}</code>
                <span>
                  {compact ? (
                    <>
                      {grant.on.kind === 'session' && grant.on.sessionId === sessionId
                        ? 'This session'
                        : describeExceptionScope(grant.on)}
                      {grant.expiresAt
                        ? ` · ends ${new Date(grant.expiresAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                            hourCycle: 'h23',
                          })}`
                        : grant.for === 'session-end'
                          ? ' · ends with the session'
                          : ' · until revoked'}
                      {grant.who.kind === 'cli' ? ` · All ${grant.who.cli} agents` : ''}
                    </>
                  ) : (
                    <>
                      {' '}
                      · {describeExceptionScope(grant.on)} · {grant.for}
                      {grant.who.kind === 'cli' ? ` · All ${grant.who.cli} agents` : ''}
                      {grant.expiresAt
                        ? ` · Expires ${new Date(grant.expiresAt).toLocaleString()}`
                        : ''}
                    </>
                  )}
                </span>
              </div>
              <button
                type="button"
                className={compact ? 'btn btn--sm btn--danger' : 'btn btn--sm'}
                aria-label={`Revoke ${grant.tool} grant`}
                disabled={readOnly || revoking !== null}
                aria-busy={revoking === grant.id || undefined}
                onClick={() => void revoke(grant.id)}
              >
                {revoking === grant.id && <IconWorking size={12} />}
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert">Could not revoke the grant. Try again.</p>}
    </section>
  );
}

export function SessionPermissionsDetails({
  session,
  policy,
  mcp,
  machineName,
  unreadable,
  onOpenActivity,
  applyNative,
  showApplyNative,
  onApplyNativeChange,
}: {
  session: Session;
  policy: PolicyUiState;
  mcp: ConduitMcpApi;
  machineName?: string;
  unreadable?: string;
  onOpenActivity?: OpenSessionActivity;
  applyNative?: boolean;
  showApplyNative?: boolean;
  onApplyNativeChange?(apply: boolean): void;
}) {
  const row = policy.sessions[session.id];
  const native = mcp.state?.native[session.id];
  const generation = mcp.nativeGeneration
    ? (mcp.nativeGeneration(session.id) ?? null)
    : session.runtime?.spawn === 'live'
      ? session.runtime.generation
      : null;
  const canLink = generation !== null && native?.atLaunch?.intent.family === 'codex';
  const [posture, setPosture] = useState<CodexPostureView>({ status: 'unavailable' });
  const alive = useRef(true);
  const postureVersion = useRef(0);
  const currentPostureScope = useRef({ id: session.id, generation });
  currentPostureScope.current = { id: session.id, generation };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    postureVersion.current += 1;
    setPosture({ status: 'unavailable' });
    if (!canLink || generation === null) return;
    let active = true;
    let changed = false;
    const queryVersion = postureVersion.current;
    const unsubscribe = subscribe((message, from) => {
      if (
        !machineName &&
        !from &&
        message.type === 'mcp:codexPostureChanged' &&
        message.sessionId === session.id &&
        message.generation === generation
      ) {
        changed = true;
        postureVersion.current += 1;
        setPosture(message.view);
      }
    });
    void mcp.codexPostureQuery(session.id, generation).then((view) => {
      if (active && !changed && postureVersion.current === queryVersion) setPosture(view);
    });
    return () => {
      active = false;
      postureVersion.current += 1;
      unsubscribe();
    };
  }, [canLink, generation, session.id, mcp.codexPostureQuery, machineName]);
  return (
    <>
      {unreadable ? (
        <p className="permission-store-notice" role="status">
          {unreadable}
        </p>
      ) : (
        <PermissionStoreNotice
          saveError={policy.saveError}
          backupWarning={policy.backupWarning}
          readOnly={policy.readOnly}
          machineName={machineName}
          onRetry={mcp.retryPolicy}
        />
      )}
      {native && (
        <SessionPermissionsNative
          key={`${session.id}:${generation ?? 'none'}:${session.runtime?.spawn ?? 'unknown'}`}
          refusal={session.startRefusal}
          native={native}
          applyNative={applyNative}
          showApplyNative={showApplyNative}
          onApplyNativeChange={onApplyNativeChange}
          posture={posture}
          handStarted={
            row?.launchedCli === null &&
            generation !== null &&
            mcp.state?.sessions[session.id]?.connected === true
          }
          onLinkThread={
            canLink && generation !== null
              ? async (uuid) => {
                  const version = postureVersion.current;
                  const result = await mcp.linkCodexThread(session.id, generation, uuid);
                  if (
                    alive.current &&
                    postureVersion.current === version &&
                    currentPostureScope.current.id === session.id &&
                    currentPostureScope.current.generation === generation
                  ) {
                    postureVersion.current += 1;
                    setPosture(result);
                    return result;
                  }
                  return { status: 'unavailable' };
                }
              : undefined
          }
        />
      )}
      <SessionPermissionActivity
        sessionId={session.id}
        getActivity={mcp.getActivity}
        onOpenActivity={onOpenActivity && ((item) => onOpenActivity(session.id, item))}
      />
      {onOpenActivity && (
        <button
          type="button"
          className="permissions-drawer__link"
          onClick={() => onOpenActivity(session.id)}
        >
          View Activity
        </button>
      )}
    </>
  );
}
