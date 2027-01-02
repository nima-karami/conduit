import type { CloudAnswer } from '@conduit/protocol/network/cloud-api';
import { useCallback, useRef, useState } from 'react';
import { problem } from '../pages/entry-page';
import { Section } from '../settings/rows';
import { useDirectory, useNetworkStore } from '../shell/seams';
import { type CloudValue, edited, useCloudValue } from './cloud-values';
import { NETWORK_STR as STR } from './sharing-strings';
import { useKeptFocus } from './use-kept-focus';

export type HandOvers = CloudAnswer<'GET hand-overs'>;

/** Those the reader made, and those that wait for their answer. */
export function useHandOvers(): CloudValue<HandOvers> {
  const { cloud } = useNetworkStore();
  return useCloudValue(
    useCallback((signal: AbortSignal) => cloud.call('GET hand-overs', { signal }), [cloud]),
  );
}

/** Networks someone wants to hand to the reader. Shows nothing when there are none. */
export function HandOverOffers({ offers, network }: { offers: HandOvers; network?: string }) {
  const { cloud } = useNetworkStore();
  const directory = useDirectory();
  const box = useRef<HTMLDivElement>(null);
  useKeptFocus(box);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = offers.filter(
    (offer) => offer.to === directory?.me && (!network || offer.network === network),
  );
  async function answer(id: string, accept: boolean) {
    setBusy(true);
    setError(null);
    const done = await cloud.call('POST networks/:id/hand-over/answer', {
      params: { id },
      body: { accept },
    });
    setBusy(false);
    edited();
    if (!done.ok) setError(problem(done.error));
  }
  return (
    <div ref={box} tabIndex={-1}>
      {mine.map((offer) => {
        // A Guest may not see the owner, and then only the network can be named.
        const owner = directory?.people.find(({ id }) => id === offer.from);
        const description = STR.offered(offer.name, owner?.name);
        const actions = (
          <>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={busy}
              onClick={() => void answer(offer.network, true)}
            >
              {STR.accept}
            </button>
            <button
              type="button"
              className="btn btn--sm"
              disabled={busy}
              onClick={() => void answer(offer.network, false)}
            >
              {STR.decline}
            </button>
          </>
        );
        return network ? (
          <Section key={offer.network} title="Ownership offered to you" status={description}>
            {actions}
          </Section>
        ) : (
          <div key={offer.network} className="network-settings__row">
            <span>{description}</span>
            {actions}
          </div>
        );
      })}
      {error && (
        <p className="network-settings__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
