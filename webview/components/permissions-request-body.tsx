import { useId, useRef, useState } from 'react';
import type { GrantChoice } from '../../src/conduit-mcp/grant-store';
import type { PermissionAnswer } from '../../src/conduit-mcp/policy-types';
import type {
  OwnerPermissionView,
  PermissionAnswerResult,
  RemoteRequestFacts,
  RequestAnswerResult,
} from '../../src/conduit-mcp/request-types';

export type PermissionsRequestBodyProps =
  | {
      kind: 'local';
      guarded?: boolean;
      request: OwnerPermissionView;
      answer(requestId: string, answer: PermissionAnswer): Promise<PermissionAnswerResult>;
    }
  | {
      kind: 'remote';
      requestId: string;
      permission: NonNullable<RemoteRequestFacts['permission']>;
      machineName: string;
      stale: boolean;
      answerable: boolean;
      guarded?: boolean;
      ownerAnswerSupported: boolean;
      onOpenTerminal?(): void;
      answer(requestId: string, answer: PermissionAnswer): Promise<RequestAnswerResult>;
    };

const narrowGrant: GrantChoice = { who: 'session', on: 'target', for: 'session-end' };
const sameChoice = (a: GrantChoice, b: Partial<GrantChoice>) =>
  a.who === b.who && a.on === b.on && a.for === b.for;
const whoLabel: Record<GrantChoice['who'], string> = {
  session: 'This session',
  cli: 'This agent kind',
  peer: 'This peer',
};
const onLabel: Record<GrantChoice['on'], string> = {
  target: 'This target only',
  folder: 'This folder',
  anywhere: 'Anywhere',
};
const forLabel: Record<GrantChoice['for'], string> = {
  'session-end': 'Until this session ends',
  '1h': '1 hour',
  '24h': '24 hours',
  'until-revoked': 'Until revoked',
};

export function PermissionsRequestBody(p: PermissionsRequestBodyProps) {
  const reasonId = useId();
  const [panel, setPanel] = useState<'allow' | 'deny' | null>(null);
  const [reason, setReason] = useState('');
  const local = p.kind === 'local' ? p.request : null;
  const remote = p.kind === 'remote' ? p : null;
  const detail = remote?.ownerAnswerSupported ? remote.permission.detail : undefined;
  const canAllow = local !== null || detail !== undefined;
  const canDenySession = local !== null || (canAllow && remote?.permission.canDenySession);
  const choices =
    local?.choices ??
    (canAllow && remote?.permission.grantable ? (remote.permission.choices ?? []) : []);
  const [selection, setSelection] = useState<Partial<GrantChoice>>(
    () =>
      choices.find((c) => sameChoice(c, narrowGrant)) ?? (choices.length === 1 ? choices[0] : {}),
  );
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const late = local?.state === 'expired';
  const answerable =
    p.kind === 'local'
      ? p.request.answerable && (p.request.state === 'open' || late)
      : p.answerable;
  const available = answerable && !remote?.stale;
  const disabled = !available || pending || receipt !== null || !!p.guarded;
  const selected = choices.find((c) => sameChoice(c, selection));
  const unavailableDetail =
    remote && !canAllow
      ? !remote.ownerAnswerSupported
        ? `Update Conduit on ${remote.machineName} to allow this from here.`
        : remote.onOpenTerminal
          ? `The full request is only in Conduit on ${remote.machineName}. Answer it there.`
          : `The full request can't be shown here, and no Conduit window on ${remote.machineName} shows it. Open Conduit there to read and answer it.`
      : null;

  const submit = async (answer: PermissionAnswer) => {
    if (disabled || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setFailure(null);
    try {
      const result =
        p.kind === 'local'
          ? await p.answer(p.request.id, answer)
          : await p.answer(p.requestId, answer);
      if (!result.ok) setFailure(result.message);
      else
        setReceipt(
          late
            ? 'Grant created. Ask the agent to try again; the expired action did not run.'
            : 'Answer sent.',
        );
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Could not send the answer. Try again.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  return (
    <section className="permissions-request-body" aria-label="Permission decision">
      <p className="permissions-request-body__why">
        Why: {p.kind === 'local' ? p.request.why : p.permission.why} ·{' '}
        <code>{p.kind === 'local' ? p.request.tool : p.permission.tool}</code>
      </p>
      {p.kind === 'remote' && (
        <p className="permissions-request-body__remote">On {p.machineName}</p>
      )}
      {detail !== undefined && (
        <pre
          aria-label="Full permission request"
          tabIndex={0}
          style={{ maxBlockSize: '12lh', overflow: 'auto', whiteSpace: 'pre' }}
        >
          {detail}
        </pre>
      )}
      {unavailableDetail && (
        <p className="permissions-request-body__unavailable">{unavailableDetail}</p>
      )}
      {!available && (
        <p className="permissions-request-body__unavailable">
          {p.kind === 'remote' && p.stale
            ? `${p.machineName} is offline. Answer when it reconnects.`
            : local?.state === 'withdrawn'
              ? `Request withdrawn${local.withdrawReason ? `: ${local.withdrawReason}` : '.'}`
              : late
                ? local?.nextTimeGrantSaved
                  ? 'This request expired. A grant was saved for next time.'
                  : 'This request expired.'
                : 'This request is no longer available to answer.'}
        </p>
      )}
      {late && available && (
        <p className="permissions-request-body__expired">
          This request expired. A grant applies only next time; the agent must retry.
        </p>
      )}
      {answerable && !late && (
        <div
          className="permissions-request-body__actions"
          role="group"
          aria-label="Answer permission request"
        >
          <button
            type="button"
            className="btn btn--sm"
            disabled={disabled}
            aria-expanded={canAllow ? panel === 'deny' : undefined}
            onClick={() => {
              if (canAllow) setPanel(panel === 'deny' ? null : 'deny');
              else void submit({ outcome: 'denied' });
            }}
          >
            {canAllow ? 'Deny ▾' : 'Deny'}
          </button>
          {!canAllow && remote?.ownerAnswerSupported && remote.onOpenTerminal && (
            <button
              type="button"
              className="btn btn--sm"
              disabled={remote.stale}
              onClick={remote.onOpenTerminal}
            >
              Open on {remote.machineName}
            </button>
          )}
          {canAllow && (
            <button
              type="button"
              className="btn btn--sm btn--primary"
              disabled={disabled}
              onClick={() => void submit({ outcome: 'allowed' })}
            >
              Allow once
            </button>
          )}
          {choices.length > 0 && (
            <button
              type="button"
              className="btn btn--sm"
              disabled={disabled}
              aria-expanded={panel === 'allow'}
              onClick={() => setPanel(panel === 'allow' ? null : 'allow')}
            >
              Allow…
            </button>
          )}
        </div>
      )}
      {late && available && choices.length > 0 && (
        <button
          type="button"
          className="btn btn--sm"
          disabled={disabled}
          aria-expanded={panel === 'allow'}
          onClick={() => setPanel(panel === 'allow' ? null : 'allow')}
        >
          Allow next time
        </button>
      )}
      {panel === 'deny' && answerable && canAllow && !late && (
        <div className="permissions-request-body__panel">
          {canAllow && (
            <>
              <label htmlFor={reasonId}>Reason for the agent (optional)</label>
              <textarea
                id={reasonId}
                className="reqtpl-field__input"
                maxLength={120}
                value={reason}
                disabled={disabled}
                onChange={(e) => setReason(e.target.value)}
              />
            </>
          )}
          <div className="permissions-request-body__actions">
            <button
              type="button"
              className="btn btn--sm"
              disabled={disabled}
              onClick={() =>
                void submit({
                  outcome: 'denied',
                  ...(reason.trim() ? { reason: reason.trim() } : {}),
                })
              }
            >
              Deny{reason.trim() ? ' and send reason' : ''}
            </button>
            {canDenySession && (
              <button
                type="button"
                className="btn btn--sm"
                disabled={disabled}
                onClick={() =>
                  void submit({
                    outcome: 'denied',
                    scope: 'session',
                    ...(reason.trim() ? { reason: reason.trim() } : {}),
                  })
                }
              >
                Deny for this session
              </button>
            )}
          </div>
        </div>
      )}
      {panel === 'allow' && choices.length > 0 && answerable && (
        <div className="permissions-request-body__panel">
          {(['who', 'on', 'for'] as const).map((key) => {
            const labels = key === 'who' ? whoLabel : key === 'on' ? onLabel : forLabel;
            const values = [...new Set(choices.map((c) => c[key]))];
            const fieldId = `${reasonId}-${key}`;
            return (
              <div key={key} className="permissions-request-body__field">
                <label htmlFor={fieldId}>
                  {key === 'who' ? 'Who' : key === 'on' ? 'On' : 'For'}
                </label>
                <select
                  id={fieldId}
                  value={selection[key] ?? ''}
                  disabled={disabled}
                  onChange={(e) => {
                    const value = values.find((option) => option === e.target.value);
                    setSelection({ ...selection, [key]: value });
                  }}
                >
                  <option value="">Choose…</option>
                  {values.map((value) => (
                    <option key={value} value={value}>
                      {(labels as Record<string, string>)[value]}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
          {selected ? (
            <p className="permissions-request-body__grant">
              Creates a grant for {whoLabel[selected.who].toLowerCase()}, on{' '}
              {onLabel[selected.on].toLowerCase()}, {forLabel[selected.for].toLowerCase()}.
            </p>
          ) : (
            <p className="permissions-request-body__grant">
              Choose an available combination to see the grant.
            </p>
          )}
          <div className="permissions-request-body__actions">
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => setPanel(null)}
              disabled={disabled}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--sm btn--primary"
              disabled={disabled || !selected}
              onClick={() => {
                if (selected) void submit({ outcome: 'allowed', grant: selected });
              }}
            >
              {late ? 'Create grant' : 'Allow'}
            </button>
          </div>
        </div>
      )}
      {pending && (
        <p className="permissions-request-body__status" role="status">
          Sending…
        </p>
      )}
      {receipt && (
        <p className="permissions-request-body__status" role="status">
          {receipt}
        </p>
      )}
      {failure && (
        <p className="permissions-request-body__error" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}
