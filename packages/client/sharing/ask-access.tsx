import type { Level, Resource } from '@conduit/protocol/network/access';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { useRef, useState } from 'react';
import { IconClose } from '../icons';
import { problem } from '../pages/entry-page';
import { useDirectory, useNetworkStore } from '../shell/seams';
import { resourceKey } from './access';
import { edited, useAccessRequests } from './cloud-values';
import { ASK_STR as STR } from './sharing-strings';
import { useKeptFocus } from './use-kept-focus';

/** Asks the owner of something locked. The answer comes under their bell, and theirs under mine. */
export function AskForAccess(props: { on: Resource; label?: string; level?: Level }) {
  return <AskForAccessIn {...props} requests={useAccessRequests()} />;
}

/** The same for one of many, where the list reads the requests once for all. */
export function AskForAccessIn({
  on,
  label = STR.ask,
  level,
  requests,
}: {
  on: Resource;
  label?: string;
  level?: Level;
  requests: ReturnType<typeof useAccessRequests>;
}) {
  const { cloud } = useNetworkStore();
  const me = useDirectory()?.me;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  useKeptFocus(box);
  const waiting = requests.value?.find(
    (request) => request.from === me && resourceKey(request.on) === resourceKey(on),
  );
  /** `settled`: the refusal that means it is already so, from another window or by its owner's answer. */
  async function run(work: ReturnType<typeof cloud.call>, settled: NetworkErrorCode) {
    setBusy(true);
    setError(null);
    const done = await work;
    setBusy(false);
    edited();
    if (!done.ok && done.error !== settled) setError(problem(done.error));
  }
  return (
    <span ref={box} tabIndex={-1} className="ask-access">
      <span role="alert" className="ask-access__error">
        {error}
      </span>
      {waiting ? (
        <>
          <span>{STR.asked}</span>
          <button
            type="button"
            className="iconbtn"
            aria-label={STR.cancel}
            title={STR.cancel}
            disabled={busy}
            onClick={() =>
              void run(
                cloud.call('DELETE access-requests/:id', { params: { id: waiting.id } }),
                'no_access',
              )
            }
          >
            <IconClose size={14} />
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn btn--sm"
          aria-label={level ? label : STR.ask}
          title={level || label === STR.ask ? undefined : STR.ask}
          disabled={busy}
          onClick={() =>
            void run(
              cloud.call('POST access-requests', { body: { on, ...(level ? { level } : {}) } }),
              'conflict',
            )
          }
        >
          {label}
        </button>
      )}
    </span>
  );
}
