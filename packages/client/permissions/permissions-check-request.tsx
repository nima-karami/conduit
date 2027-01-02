import type {
  PreviewDraft,
  PreviewIntent,
  PreviewResult,
  Reason,
} from '@conduit/workspace/conduit-mcp/policy-types';
import { useId, useRef, useState } from 'react';
import { SelectField } from '../components/select-field';
import { IconWorking } from '../loading/loading';
import { decisionWords } from './permission-words';

export interface CheckRequestSession {
  id: string;
  label: string;
}

function reasonLabel(reason: Reason): string {
  switch (reason.by) {
    case 'floor':
      return `Policy floor: ${reason.floor}`;
    case 'deny':
      return `Denied by an exception at ${reason.point.kind}`;
    case 'session-deny':
      return 'Denied for this session';
    case 'override':
      return 'One-use override';
    case 'grant':
      return 'Active grant';
    case 'exception':
      return `Exception at ${reason.point.kind}`;
    case 'profile':
      return `Role at ${reason.point.kind}`;
  }
}

export function PermissionsCheckRequest({
  sessions,
  fixedSessionId,
  draft,
  expectedToken,
  previewPolicy,
}: {
  sessions: readonly CheckRequestSession[];
  fixedSessionId?: string;
  draft: PreviewDraft | null;
  expectedToken: string;
  previewPolicy: (
    sessionId: string,
    intent: PreviewIntent,
    draft: PreviewDraft | null,
    expectedToken: string,
  ) => Promise<PreviewResult | null>;
}) {
  const fieldsId = useId();
  const [chosenSession, setChosenSession] = useState('');
  const sessionId = fixedSessionId ?? chosenSession;
  const compact = fixedSessionId !== undefined;
  const [tool, setTool] = useState<PreviewIntent['tool']>('close_session');
  const [targetSessionId, setTargetSessionId] = useState('');
  const [filePath, setFilePath] = useState('');
  const [response, setResponse] = useState<{ key: string; result: PreviewResult | null } | null>(
    null,
  );
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const request = useRef(0);
  const key = JSON.stringify([
    sessionId,
    tool,
    targetSessionId,
    filePath,
    draft,
    expectedToken,
    sessions,
  ]);
  const currentKey = useRef(key);
  if (currentKey.current !== key) {
    currentKey.current = key;
    request.current++;
  }
  const result = response?.key === key ? response.result : null;
  const unavailable = response?.key === key && response.result === null;
  const pending = pendingKey === key;
  const selectedSession = sessions.some((session) => session.id === sessionId);
  const selectedTarget = sessions.some((session) => session.id === targetSessionId);
  const canCheck =
    selectedSession && (tool === 'close_session' ? selectedTarget : filePath.trim().length > 0);
  const check = async () => {
    if (!canCheck) return;
    const id = ++request.current;
    const intent: PreviewIntent =
      tool === 'close_session' ? { tool, targetSessionId } : { tool, path: filePath };
    setPendingKey(key);
    setResponse(null);
    try {
      const next = await previewPolicy(sessionId, intent, draft, expectedToken);
      if (id !== request.current || currentKey.current !== key) return;
      setResponse({ key, result: next });
    } catch {
      if (id !== request.current || currentKey.current !== key) return;
      setResponse({ key, result: null });
    } finally {
      if (id === request.current) setPendingKey(null);
    }
  };
  const hint = `Check current policy without running the request. ${
    draft ? 'The current draft is included.' : 'No draft is included.'
  }`;
  const sessionOptions = (none: string) => [
    { value: '', label: none },
    ...sessions.map((session) => ({ value: session.id, label: session.label })),
  ];
  return (
    <section
      className={
        compact
          ? 'session-permissions__section permission-agent-preview'
          : 'session-permissions__section'
      }
      aria-labelledby={`${fieldsId}-heading`}
    >
      <h3 id={`${fieldsId}-heading`} title={hint} aria-describedby={`${fieldsId}-hint`}>
        Check a request
      </h3>
      <span id={`${fieldsId}-hint`} className="sr-only">
        {hint}
      </span>
      <div className="permissions-fields">
        {!compact && (
          <span className="permissions-field">
            <label htmlFor={`${fieldsId}-session`}>Session</label>
            <SelectField
              id={`${fieldsId}-session`}
              ariaLabel="Session"
              value={sessionId}
              options={sessionOptions('Choose a session')}
              onChange={setChosenSession}
            />
          </span>
        )}
        <span className="permissions-field">
          <label htmlFor={`${fieldsId}-action`}>Action</label>
          <SelectField
            id={`${fieldsId}-action`}
            ariaLabel="Action"
            value={tool}
            options={[
              { value: 'close_session', label: 'close_session' },
              { value: 'open_file', label: 'open_file' },
            ]}
            onChange={(value) => setTool(value === 'open_file' ? 'open_file' : 'close_session')}
          />
        </span>
        {tool === 'close_session' ? (
          <span className="permissions-field">
            <label htmlFor={`${fieldsId}-target`}>{compact ? 'Target' : 'Target session'}</label>
            <SelectField
              id={`${fieldsId}-target`}
              ariaLabel={compact ? 'Target' : 'Target session'}
              value={targetSessionId}
              options={sessionOptions('Choose a target')}
              onChange={setTargetSessionId}
            />
          </span>
        ) : (
          <label className="permissions-field">
            Absolute file path
            <input value={filePath} onChange={(event) => setFilePath(event.target.value)} />
          </label>
        )}
        <button
          type="button"
          className={compact ? 'btn btn--sm btn--primary' : 'btn btn--sm'}
          disabled={!canCheck || pending}
          aria-busy={pending || undefined}
          onClick={() => void check()}
        >
          {pending && <IconWorking size={12} />}
          {compact ? 'Check' : 'Check request'}
        </button>
      </div>
      <div
        className={compact ? 'permission-agent-preview__result' : undefined}
        role="status"
        aria-live="polite"
      >
        {compact && <span>Result</span>}
        {result?.ok && (
          <p>
            <strong>
              {compact
                ? decisionWords(result.decision.decision)
                : result.decision.decision.toUpperCase()}
            </strong>{' '}
            — {reasonLabel(result.decision.reason)}. Runtime conditions have not been evaluated.
          </p>
        )}
        {result && !result.ok && (
          <p>
            {result.error === 'conflict'
              ? 'Policy changed. Refresh the policy and check again.'
              : result.error === 'not-found'
                ? 'The session is no longer available.'
                : result.error === 'read-only'
                  ? 'Policy is read-only; this request cannot be checked.'
                  : 'The request or draft is invalid or unsupported.'}
          </p>
        )}
        {unavailable && <p>The check is unavailable. Try again.</p>}
      </div>
    </section>
  );
}
