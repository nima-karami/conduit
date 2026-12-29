import type { Grant, PolicyUiState } from '@conduit/workspace/conduit-mcp/policy-types';
import { useEffect, useRef, useState } from 'react';
import { IconWorking } from '../loading/loading';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { useMovingRows } from '../motion/moving-rows';
import { machineLabel, type PermissionController } from './permissions-agents-list';
import { describeExceptionScope } from './session-permission-exceptions';
import '../components/loading-places.css';

const rowKeyOf = (element: HTMLElement) => element.dataset.row ?? null;

const GRANTS_HINT =
  'Permissions granted for a specific action and scope. Other restrictions still apply.';

export interface PermissionsGrantsProps {
  policy: PolicyUiState;
  controllers?: readonly PermissionController[];
  spaceName?(id: string): string;
  grantLifecycle: ConduitMcpApi['grantLifecycle'];
}

type Operation = Parameters<ConduitMcpApi['grantLifecycle']>[0];

function owner(
  grant: Grant,
  policy: PolicyUiState,
  controllers?: readonly PermissionController[],
): string {
  if (grant.who.kind === 'session')
    return `Session ${policy.sessions[grant.who.sessionId]?.label ?? grant.who.sessionId}`;
  if (grant.who.kind === 'cli') return `${grant.who.cli} sessions`;
  return machineLabel(controllers, grant.who.machineId);
}

function expiry(grant: Pick<Grant, 'expiresAt'>): string {
  return grant.expiresAt
    ? `Expires ${new Date(grant.expiresAt).toLocaleString()}`
    : 'No timed expiry';
}

export function PermissionsGrants({
  policy,
  controllers,
  spaceName,
  grantLifecycle,
}: PermissionsGrantsProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  // Its Undo is here in the page, so a revoked grant only falls.
  const removing = useMovingRows(sectionRef, null, rowKeyOf, false, 'li[data-row]');
  useEffect(() => {
    if (!receipt) return;
    undoRef.current?.focus();
    const timer = window.setTimeout(() => {
      setReceipt(null);
      if (document.activeElement === undoRef.current) headingRef.current?.focus();
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [receipt]);

  async function run(operation: Operation) {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await grantLifecycle(operation);
      if (!result) setError('Could not reach the permissions service. Try again.');
      else if (!result.ok)
        setError(
          `Could not save the grant change (${result.error}).${result.applied === 'tightening' ? ' The restriction was applied in memory.' : ''}`,
        );
      else if (operation.kind === 'revoke' && result.undoToken) setReceipt(result.undoToken);
      else if (operation.kind === 'undo') {
        setReceipt(null);
        headingRef.current?.focus();
      }
    } catch {
      setError('Could not save the grant change. Try again.');
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      ref={sectionRef}
      className="permissions-grants"
      aria-labelledby="permissions-grants-heading"
    >
      <h3
        id="permissions-grants-heading"
        ref={headingRef}
        tabIndex={-1}
        title={GRANTS_HINT}
        aria-describedby="permissions-grants-hint"
      >
        Grants
      </h3>
      <span id="permissions-grants-hint" className="sr-only">
        {GRANTS_HINT}
      </span>
      {policy.readOnly && <p>Permissions are read-only.</p>}
      {error && <p role="alert">{error}</p>}
      {pending && (
        <p className="drop-line" role="status">
          <IconWorking size={12} />
          Saving grant change…
        </p>
      )}
      {receipt && (
        <div role="status">
          Grant revoked.{' '}
          <button
            ref={undoRef}
            type="button"
            className="btn btn--sm"
            disabled={pending || policy.readOnly}
            onClick={() => void run({ kind: 'undo', token: receipt })}
          >
            Undo
          </button>
        </div>
      )}
      {policy.grants.length === 0 ? (
        <p>No grants yet.</p>
      ) : (
        <ul className="permissions-grants__list">
          {policy.grants.map((grant) => {
            const operation = (kind: 'extend' | 'renew' | 'revoke'): Operation => ({
              kind,
              id: grant.id,
              revision: grant.lifecycleRevision ?? 0,
              expectedToken: policy.editToken,
            });
            const active =
              grant.state === 'active' &&
              (grant.expiresAt === null || Date.parse(grant.expiresAt) > Date.now());
            const canExtend = active && grant.expiresAt !== null;
            const canRenew =
              grant.state === 'expired' && (grant.for === '1h' || grant.for === '24h');
            const canRevoke = grant.state === 'active' || grant.state === 'suspended';
            return (
              <li className="permissions-grants__item" key={grant.id} data-row={grant.id}>
                <strong>{grant.tool}</strong>{' '}
                <span>
                  {grant.state}
                  {grant.expiring && active ? ' · Expiring soon' : ''}
                </span>
                <p>
                  {owner(grant, policy, controllers)} ·{' '}
                  {describeExceptionScope(grant.on, spaceName)} · {grant.for}
                </p>
                <p>
                  {expiry(grant)} ·{' '}
                  {grant.useCount !== undefined
                    ? `${grant.useCount} uses`
                    : grant.lastUsedAt
                      ? `Last used ${new Date(grant.lastUsedAt).toLocaleString()}`
                      : 'No recorded use'}{' '}
                  · {grant.requestId ? 'From permission request' : 'Grant'}
                </p>
                {canExtend && (
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={pending || policy.readOnly}
                    aria-label={`Extend ${grant.tool} grant by one hour`}
                    onClick={() => void run(operation('extend'))}
                  >
                    Extend +1h
                  </button>
                )}
                {canRenew && (
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={pending || policy.readOnly}
                    aria-label={`Renew ${grant.tool} grant`}
                    onClick={() => void run(operation('renew'))}
                  >
                    Renew
                  </button>
                )}
                {canRevoke && (
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={pending || policy.readOnly}
                    aria-label={`Revoke ${grant.tool} grant`}
                    onClick={() => {
                      removing(grant.id);
                      void run(operation('revoke'));
                    }}
                  >
                    Revoke
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
