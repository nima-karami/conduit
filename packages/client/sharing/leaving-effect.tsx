import type { CloudAnswer } from '@conduit/protocol/network/cloud-api';
import { type ReactNode, useCallback } from 'react';
import { useDirectory, useNetworkStore } from '../shell/seams';
import { useCloudValue } from './cloud-values';
import { NETWORK_STR as STR } from './sharing-strings';

/** How many of someone's machines leave with them, and how many people lose those. */
export type Leaving = CloudAnswer<'GET networks/:id/people/:person/effect'>;

/** Null while it is read and when it can't be: what the question says never waits for the count. */
export function LeavingEffect({
  network,
  person,
  children,
}: {
  network: string;
  person: string;
  children(effect: Leaving | null): ReactNode;
}) {
  const { cloud } = useNetworkStore();
  const { value } = useCloudValue(
    useCallback(
      (signal: AbortSignal) =>
        cloud.call('GET networks/:id/people/:person/effect', {
          params: { id: network, person },
          signal,
        }),
      [cloud, network, person],
    ),
  );
  return <>{children(value)}</>;
}

/** What the reader loses, and others with them, by leaving. */
export function LeaveEffect({ network }: { network: string }) {
  const me = useDirectory()?.me;
  return (
    me && (
      <LeavingEffect network={network} person={me}>
        {(effect) => `${STR.machinesLeave('you', effect)} ${STR.leaveEffect}`.trim()}
      </LeavingEffect>
    )
  );
}
