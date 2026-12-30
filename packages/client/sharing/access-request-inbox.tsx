import type { Level } from '@conduit/protocol/network/access';
import type { CloudAnswer } from '@conduit/protocol/network/cloud-api';
import { UserRound } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { AttentionRow } from '../attention/attention-row';
import { problem } from '../pages/entry-page';
import { ageLabel } from '../requests/request-view-model';
import { useDirectory, useNetworkStore } from '../shell/seams';
import { nameOf } from './access';
import { edited } from './cloud-values';
import { ConfirmControl } from './confirm-control';
import './access-request-inbox.css';

export type IncomingAccessRequests = CloudAnswer<'GET access-requests'>;

export type AskAccessConfirmation = (
  id: string,
  question: Omit<Parameters<typeof ConfirmControl>[0], 'onClose'>,
) => void;

export function AccessRequestInbox({
  requests,
  confirmControl,
  now = Date.now(),
}: {
  requests: IncomingAccessRequests;
  confirmControl?: AskAccessConfirmation | undefined;
  now?: number;
}) {
  return requests.map((request) => (
    <AccessRequestRow
      key={request.id}
      request={request}
      confirmControl={confirmControl}
      now={now}
    />
  ));
}

function AccessRequestRow({
  request,
  confirmControl,
  now,
}: {
  request: IncomingAccessRequests[number];
  confirmControl: AskAccessConfirmation | undefined;
  now: number;
}) {
  const directory = useDirectory();
  const { cloud } = useNetworkStore();
  const [warning, setWarning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [answered, setAnswered] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const openedAt = useRef<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    if (expanded) group.current?.focus();
  }, [expanded]);
  const person = directory?.people.find(({ id }) => id === request.from)?.name ?? 'Someone';
  const named = directory && nameOf(directory, request.on);
  const level = request.level ?? 'view';
  const target = named?.name ?? request.on.kind;
  const detail =
    level === 'control' && request.on.kind === 'session'
      ? `Asks to type in ${target}`
      : `Asks for ${level === 'control-start' ? 'Control and Start' : level === 'control' ? 'Control' : 'View'} on ${target}`;
  const toggle = () => {
    if (expanded) {
      openedAt.current = null;
      opener.current?.focus();
    }
    setExpanded(!expanded);
  };
  async function answer(level: Level | null) {
    setBusy(true);
    setError('');
    try {
      const result = await cloud.call('POST access-requests/:id/answer', {
        params: { id: request.id },
        body: { level },
      });
      if (result.ok) setAnswered(true);
      else setError(problem(result.error) ?? 'Could not answer the request.');
      edited();
      return result;
    } finally {
      setBusy(false);
    }
  }
  if (answered) return null;
  return (
    <div
      onClickCapture={(event) => {
        if (event.detail === 0) return;
        if (!(event.target instanceof Node)) return;
        if (opener.current?.contains(event.target)) {
          if (!expanded) openedAt.current = { x: event.clientX, y: event.clientY };
          if (expanded && event.detail > 1) {
            event.stopPropagation();
            group.current?.focus();
          }
        } else if (group.current?.contains(event.target)) {
          // An opening click can move the panel and leave an action under the same pointer.
          const at = openedAt.current;
          if (event.detail > 1 || (at?.x === event.clientX && at.y === event.clientY)) {
            event.stopPropagation();
            group.current.focus();
          } else {
            openedAt.current = null;
          }
        }
      }}
    >
      <AttentionRow
        entry={{
          key: request.id,
          kind: 'request',
          sessionId: null,
          threadId: null,
          reason: null,
          handle: null,
        }}
        icon={<UserRound size={16} className="needs-row-icon needs-row-icon--needs" aria-hidden />}
        name={person}
        detail={detail}
        label={`${person}, ${detail}`}
        time={ageLabel(new Date(request.at).toISOString(), now)}
        openRef={opener}
        expanded={expanded}
        onOpen={toggle}
      />
      {expanded && (
        <div
          ref={group}
          className="needs-access-request"
          role="group"
          aria-label={`Access request from ${person}`}
          tabIndex={-1}
        >
          {error && <span role="alert">{error}</span>}
          <button
            type="button"
            className="btn btn--sm"
            disabled={busy}
            onClick={() => {
              if (level === 'view') void answer(level);
              else if (confirmControl)
                confirmControl(request.id, {
                  people: [person],
                  given: named ? [named] : [],
                  run: () => answer(level),
                });
              else setWarning(true);
            }}
          >
            Allow
          </button>
          <button
            type="button"
            className="btn btn--sm"
            disabled={busy}
            onClick={() => void answer(null)}
          >
            Decline
          </button>
          <button type="button" className="btn btn--sm" onClick={toggle}>
            Back
          </button>
          {warning && (
            <ConfirmControl
              people={[person]}
              given={named ? [named] : []}
              run={() => answer(level)}
              onClose={() => setWarning(false)}
            />
          )}
        </div>
      )}
    </div>
  );
}
