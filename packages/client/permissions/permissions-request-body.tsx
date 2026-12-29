import type { GrantChoice } from '@conduit/workspace/conduit-mcp/grant-store';
import type { PermissionAnswer } from '@conduit/workspace/conduit-mcp/policy-types';
import type {
  OwnerPermissionView,
  PermissionAnswerResult,
} from '@conduit/workspace/conduit-mcp/request-types';
import { useId, useRef, useState } from 'react';
import { SelectField } from '../components/select-field';
import { IconWorking } from '../loading/loading';
import { onDemand, useOnDemand } from '../on-demand';
import '../components/loading-places.css';

export interface PermissionsRequestBodyProps {
  guarded?: boolean;
  request: OwnerPermissionView;
  answer(requestId: string, answer: PermissionAnswer): Promise<PermissionAnswerResult>;
}

/** The request popup is in the first load, and its motion is not. */
const motionCode = onDemand(() =>
  import('./request-motion').then(({ RequestMotion }) => ({ RequestMotion })),
);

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
  const body = useRef<HTMLElement>(null);
  const motion = useOnDemand(motionCode, true);
  const [reason, setReason] = useState('');
  const { request } = p;
  const { choices } = request;
  const [selection, setSelection] = useState<Partial<GrantChoice>>(
    () => choices.find((c) => sameChoice(c, narrowGrant)) ?? {},
  );
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const late = request.state === 'expired';
  const answerable = request.answerable && (request.state === 'open' || late);
  const disabled = !answerable || pending || receipt !== null || !!p.guarded;
  const selected = choices.find((c) => sameChoice(c, selection));

  const submit = async (answer: PermissionAnswer) => {
    if (disabled || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setFailure(null);
    try {
      const result = await p.answer(request.id, answer);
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
    <section ref={body} className="permissions-request-body" aria-label="Permission decision">
      <p className="permissions-request-body__why">Why: {request.why}</p>
      {!answerable && (
        <p className="permissions-request-body__unavailable">
          {request.state === 'withdrawn'
            ? `Request withdrawn${request.withdrawReason ? `: ${request.withdrawReason}` : '.'}`
            : late
              ? request.nextTimeGrantSaved
                ? 'This request expired. A grant was saved for next time.'
                : 'This request expired.'
              : 'This request is no longer available to answer.'}
        </p>
      )}
      {late && answerable && (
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
            aria-expanded={panel === 'deny'}
            onClick={() => setPanel(panel === 'deny' ? null : 'deny')}
          >
            Deny ▾
          </button>
          <button
            type="button"
            className="btn btn--sm btn--primary"
            disabled={disabled}
            onClick={() => void submit({ outcome: 'allowed' })}
          >
            Allow once
          </button>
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
      {late && answerable && choices.length > 0 && (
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
      {panel === 'deny' && answerable && !late && (
        <div className="permissions-request-body__panel">
          <label htmlFor={reasonId}>Reason for the agent (optional)</label>
          <textarea
            id={reasonId}
            className="reqtpl-field__input"
            maxLength={120}
            value={reason}
            disabled={disabled}
            onChange={(e) => setReason(e.target.value)}
          />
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
            {request.sessionId !== null && (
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
                <SelectField
                  id={fieldId}
                  ariaLabel={key === 'who' ? 'Who' : key === 'on' ? 'On' : 'For'}
                  value={selection[key] ?? ''}
                  options={[
                    { value: '', label: 'Choose…' },
                    ...values.map((value) => ({
                      value,
                      label: (labels as Record<string, string>)[value],
                    })),
                  ]}
                  disabled={disabled}
                  onChange={(picked) =>
                    setSelection({
                      ...selection,
                      [key]: values.find((option) => option === picked),
                    })
                  }
                />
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
        <p className="permissions-request-body__status drop-line" role="status">
          <IconWorking size={12} />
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
      {motion && <motion.RequestMotion body={body} open={panel ?? ''} />}
    </section>
  );
}
