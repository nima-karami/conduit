import type { ActivityEntry } from '@conduit/workspace/conduit-mcp/activity-log';
import type { Reason, Scope } from '@conduit/workspace/conduit-mcp/policy-types';
import type { ToolName } from '@conduit/workspace/conduit-mcp/tool-policy';
import { useEffect, useId, useRef, useState } from 'react';
import { IconClose } from '../icons';
import { IconWorking } from '../loading/loading';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { useDisplayHandle } from '../messages/display-handle';
import { activityTime, decisionWords } from './permission-words';
import { TOOLS_STR } from './permissions-strings';

function pointLabel(
  point: Extract<Reason, { point: unknown }>['point'],
  nameOf: (machineId: string) => string | undefined,
): string {
  switch (point.kind) {
    case 'default':
      return 'default';
    case 'cli':
      return `${point.cli} sessions`;
    case 'session':
      return `session ${point.sessionId}`;
    case 'peer':
      return nameOf(point.machineId) ?? 'removed machine';
  }
}
function reasonLabel(reason: Reason, nameOf: (machineId: string) => string | undefined): string {
  switch (reason.by) {
    case 'floor':
      return `Floor: ${reason.floor}`;
    case 'deny':
      return `Deny exception at ${pointLabel(reason.point, nameOf)}`;
    case 'session-deny':
      return 'Session denial';
    case 'override':
      return 'One-use override';
    case 'grant':
      return 'Grant';
    case 'exception':
      return `Exception at ${pointLabel(reason.point, nameOf)}`;
    case 'profile':
      return `Role at ${pointLabel(reason.point, nameOf)}`;
  }
}

export interface ActivityExceptionSource {
  row: ActivityEntry;
  tool: ToolName;
  scope: Scope;
}

export function PermissionsActivityWhy({
  row,
  knownMachine,
  machineNameOf = () => undefined,
  sessionNameOf,
  canAllowOnce,
  canEditException = true,
  onAllowOnce,
  onAddException,
  onClose,
}: {
  row: ActivityEntry;
  knownMachine?: string;
  machineNameOf?(machineId: string): string | undefined;
  sessionNameOf?(sessionId: string | null): string | null;
  canAllowOnce: boolean;
  canEditException?: boolean;
  onAllowOnce: (row: ActivityEntry) => Promise<boolean>;
  onAddException: (source: ActivityExceptionSource) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const display = useDisplayHandle();
  const heading = useRef<HTMLHeadingElement>(null);
  const [pendingRow, setPendingRow] = useState<string | null>(null);
  const [answer, setAnswer] = useState<{ key: string; result: 'allowed' | 'refused' } | null>(null);
  const key = JSON.stringify([row.id, row.at]);
  const current = useRef(key);
  current.current = key;
  const pending = pendingRow === key;
  const result = answer?.key === key ? answer.result : null;
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const trace = row.trace;
  const facts = trace?.facts;
  const target =
    facts?.principal.kind === 'session' && facts.targets.length === 1 ? facts.targets[0] : null;
  const exactScope: Scope | null =
    target && facts?.tool === 'close_session' && target.sessionId !== null
      ? { kind: 'session', sessionId: target.sessionId }
      : target && facts?.tool === 'open_file' && target.path !== null
        ? { kind: 'path', path: target.path }
        : null;
  const eligibleOnce =
    canAllowOnce &&
    trace?.decision === 'deny' &&
    trace.reason.by === 'deny' &&
    facts?.tool === 'close_session' &&
    exactScope?.kind === 'session';
  const allow = async () => {
    setPendingRow(key);
    try {
      const result = (await onAllowOnce(row)) ? 'allowed' : 'refused';
      if (current.current === key) setAnswer({ key, result });
    } catch {
      if (current.current === key) setAnswer({ key, result: 'refused' });
    } finally {
      setPendingRow((pendingKey) => (pendingKey === key ? null : pendingKey));
    }
  };
  return (
    <aside
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="permission-why-heading">
        <h2 id={titleId} ref={heading} tabIndex={-1}>
          {row.action}
        </h2>
        <button type="button" className="iconbtn" aria-label="Close Why" onClick={onClose}>
          <IconClose size={15} />
        </button>
      </header>
      <div className="permission-why-body">
        <dl>
          <dt>Decision</dt>
          <dd>{row.decision ? decisionWords(row.decision) : '—'}</dd>
          <dt>Time</dt>
          <dd>
            <time dateTime={row.at}>{activityTime(row.at)}</time>
          </dd>
          <dt>Agent</dt>
          <dd>
            {sessionNameOf?.(row.principal.sessionId) ??
              (row.principal.handle
                ? display(row.principal.handle, knownMachine)
                : 'Unknown session')}
          </dd>
          <dt>Target</dt>
          <dd>{row.target ?? '—'}</dd>
          <dt>Decided by</dt>
          <dd>{row.decidedBy ?? '—'}</dd>
          <dt>Source</dt>
          <dd>
            {row.lane === 'conduit' ? 'Conduit' : row.lane === 'observed' ? 'Observed' : 'Note'}
          </dd>
          <dt>Program</dt>
          <dd>{row.cli ? MCP_STR.cliName[row.cli] : '—'}</dd>
          <dt>Duration</dt>
          <dd>
            {row.durationMs === null
              ? '—'
              : row.durationMs < 1000
                ? `${row.durationMs} ms`
                : `${(row.durationMs / 1000).toLocaleString([], { maximumFractionDigits: 1 })} s`}
          </dd>
        </dl>
        {row.lane === 'observed' ? (
          <p>This is an observed CLI action. Conduit did not record a policy decision for it.</p>
        ) : !trace ? (
          <p>Decision details are unavailable for this Activity entry.</p>
        ) : (
          <>
            <h3>Why</h3>
            <dl>
              {trace.assignment && (
                <>
                  <dt>Role</dt>
                  <dd>{trace.assignment.profileName}</dd>
                </>
              )}
              <dt>{row.action}</dt>
              <dd>{decisionWords(trace.decision)}</dd>
              {!!trace.rule?.reach && (
                <>
                  <dt>Reach</dt>
                  <dd>{TOOLS_STR.reach[trace.rule.reach]}</dd>
                </>
              )}
              <dt>Reason</dt>
              <dd>{reasonLabel(trace.reason, machineNameOf)}</dd>
            </dl>
            <details className="permission-why-evidence">
              <summary>Decision details</summary>
              {trace.assignment && <p>{pointLabel(trace.assignment.point, machineNameOf)}</p>}
              <p>Decision time: {trace.decidedAt}</p>
              {trace.withoutWinner && (
                <p>
                  Without this winner: {decisionWords(trace.withoutWinner.decision)} —{' '}
                  {reasonLabel(trace.withoutWinner.reason, machineNameOf)}
                </p>
              )}
              <p>
                Runtime outcome: {trace.runtime.outcome}
                {trace.runtime.code ? ` (${trace.runtime.code})` : ''}
              </p>
            </details>
          </>
        )}
        {result === 'allowed' && <p role="status">The agent may retry this target once.</p>}
        {result === 'refused' && (
          <p role="status">Allow once is unavailable. The policy or session may have changed.</p>
        )}
      </div>
      {trace &&
        (eligibleOnce ||
          (canEditException && trace.reason.by !== 'floor' && exactScope && facts)) && (
          <footer className="permission-why-actions">
            {canEditException && trace?.reason.by !== 'floor' && exactScope && facts && (
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => onAddException({ row, tool: facts.tool, scope: exactScope })}
              >
                Add exception
              </button>
            )}
            {eligibleOnce && (
              <button
                type="button"
                className="btn btn--sm btn--primary"
                title="The agent must retry. Current conditions are checked again."
                disabled={pending || result === 'allowed'}
                aria-busy={pending || undefined}
                onClick={() => void allow()}
              >
                {pending && <IconWorking size={12} />}
                Allow this once
              </button>
            )}
          </footer>
        )}
    </aside>
  );
}
