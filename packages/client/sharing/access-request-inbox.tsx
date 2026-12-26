import type { Level } from '@conduit/protocol/network/access';
import type { CloudAnswer } from '@conduit/protocol/network/cloud-api';
import { useState } from 'react';
import { problem } from '../pages/entry-page';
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
}: {
  requests: IncomingAccessRequests;
  confirmControl?: AskAccessConfirmation | undefined;
}) {
  return requests.map((request) => (
    <AccessRequestRow key={request.id} request={request} confirmControl={confirmControl} />
  ));
}

function AccessRequestRow({
  request,
  confirmControl,
}: {
  request: IncomingAccessRequests[number];
  confirmControl: AskAccessConfirmation | undefined;
}) {
  const directory = useDirectory();
  const { cloud } = useNetworkStore();
  const [warning, setWarning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [answered, setAnswered] = useState(false);
  const person = directory?.people.find(({ id }) => id === request.from)?.name ?? 'Someone';
  const named = directory && nameOf(directory, request.on);
  const level = request.level ?? 'view';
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
    <div className="needs-access-request">
      <span>
        {person} requests{' '}
        {level === 'control-start' ? 'Control and Start' : level === 'control' ? 'Control' : 'View'}{' '}
        for {named?.name ?? request.on.kind}.
      </span>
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
      {warning && (
        <ConfirmControl
          people={[person]}
          given={named ? [named] : []}
          run={() => answer(level)}
          onClose={() => setWarning(false)}
        />
      )}
    </div>
  );
}
