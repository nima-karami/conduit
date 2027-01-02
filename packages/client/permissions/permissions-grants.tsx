import type { Grant, PolicyUiState } from '@conduit/workspace/conduit-mcp/policy-types';
import { useEffect, useRef, useState } from 'react';
import type { MenuEntry } from '../components/context-menu';
import { MenuButton } from '../components/menu-button';
import { IconMore } from '../icons';
import { IconWorking } from '../loading/loading';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { useMovingRows } from '../motion/moving-rows';
import { machineLabel, type PermissionController } from './permissions-agents-list';
import { describeExceptionScope } from './session-permission-exceptions';
import '../components/loading-places.css';
import './settings-permissions.css';

const rowKeyOf = (element: HTMLElement) => element.dataset.row ?? null;

const GRANTS_HINT =
  'Permissions granted for a specific action and scope. Other restrictions still apply.';

export interface PermissionsGrantsProps {
  policy: PolicyUiState;
  controllers?: readonly PermissionController[];
  spaceName?(id: string): string;
  sessionName?(id: string): string;
  grantLifecycle: ConduitMcpApi['grantLifecycle'];
}

type Operation = Parameters<ConduitMcpApi['grantLifecycle']>[0];

function owner(
  grant: Grant,
  policy: PolicyUiState,
  controllers?: readonly PermissionController[],
  sessionName?: (id: string) => string,
): string {
  if (grant.who.kind === 'session')
    return (
      sessionName?.(grant.who.sessionId) ??
      policy.sessions[grant.who.sessionId]?.label ??
      grant.who.sessionId
    );
  if (grant.who.kind === 'cli') return `${grant.who.cli} sessions`;
  return machineLabel(controllers, grant.who.machineId);
}

function expiry(grant: Grant): string {
  if (grant.state === 'revoked') return 'Revoked';
  if (grant.expiresAt) {
    const time = new Date(grant.expiresAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    return grant.state === 'expired' ? `Expired ${time}` : time;
  }
  return grant.for === 'session-end' ? 'Session end' : 'When revoked';
}

export function PermissionsGrants({
  policy,
  controllers,
  spaceName,
  sessionName,
  grantLifecycle,
}: PermissionsGrantsProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ grantId: string; token: string } | null>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  // Its Undo is here in the page, so a revoked grant only falls.
  const removing = useMovingRows(sectionRef, null, rowKeyOf, false, 'tr[data-row]');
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
      else if (operation.kind === 'revoke' && result.undoToken)
        setReceipt({ grantId: operation.id, token: result.undoToken });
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

  const undo = receipt && (
    <button
      ref={undoRef}
      type="button"
      className="btn btn--sm"
      disabled={pending || policy.readOnly}
      onClick={() => void run({ kind: 'undo', token: receipt.token })}
    >
      Undo
    </button>
  );
  return (
    <section
      ref={sectionRef}
      className="permissions-grants"
      aria-labelledby="permissions-grants-heading"
    >
      <h3
        className="sr-only"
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
        <span className="sr-only" role="status">
          Grant revoked.
        </span>
      )}
      {receipt && !policy.grants.some(({ id }) => id === receipt.grantId) && undo}
      {policy.grants.length === 0 ? (
        <p>No grants</p>
      ) : (
        <table className="permission-grants-table">
          <thead>
            <tr>
              <th>What</th>
              <th>Agent</th>
              <th>Scope</th>
              <th>Ends</th>
              <th>Uses</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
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
              const items: MenuEntry[] = [];
              if (active && grant.expiresAt !== null)
                items.push({
                  label: 'Extend by one hour',
                  onClick: () => void run(operation('extend')),
                });
              if (grant.state === 'expired' && (grant.for === '1h' || grant.for === '24h'))
                items.push({ label: 'Renew', onClick: () => void run(operation('renew')) });
              if (grant.state === 'active' || grant.state === 'suspended')
                items.push({
                  label: 'Revoke',
                  danger: true,
                  onClick: () => {
                    removing(grant.id);
                    void run(operation('revoke'));
                  },
                });
              const who = owner(grant, policy, controllers, sessionName);
              const scope = describeExceptionScope(grant.on, spaceName);
              return (
                <tr key={grant.id} data-row={grant.id} data-state={grant.state}>
                  <th scope="row">
                    <code>{grant.tool}</code>
                    {grant.state === 'suspended' && (
                      <small className="permission-grants-suspended">Suspended</small>
                    )}
                    <small className="permission-grants-compact">
                      {who} · {scope}
                    </small>
                  </th>
                  <td>
                    {who}
                    <small className="permission-grants-scope">{scope}</small>
                  </td>
                  <td>{scope}</td>
                  <td>{receipt?.grantId === grant.id ? 'Revoked' : expiry(grant)}</td>
                  <td>{grant.useCount ?? '—'}</td>
                  <td>
                    {receipt?.grantId === grant.id
                      ? undo
                      : items.length > 0 &&
                        !policy.readOnly && (
                          <MenuButton
                            label={`Actions for ${grant.tool} grant`}
                            icon={<IconMore size={16} />}
                            items={
                              pending ? items.map((item) => ({ ...item, disabled: true })) : items
                            }
                          />
                        )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
