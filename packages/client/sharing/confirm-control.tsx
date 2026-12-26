import type { NetworkResult } from '@conduit/protocol/network/result';
import { AccountDialog } from '../pages/account-dialog';
import type { Named } from './access';
import { SHARING_STR as STR } from './sharing-strings';

/** The one warning before someone else gets Control or Start (People §2.3 item 3). */
export function ConfirmControl({
  people,
  given,
  run,
  onClose,
}: {
  /** Their names. */
  people: readonly string[];
  given: readonly Named[];
  run(): Promise<NetworkResult<unknown>>;
  onClose(): void;
}) {
  const machines = [...new Set(given.flatMap(({ machine }) => machine ?? []))];
  return (
    <AccountDialog
      question={{
        title: STR.controlTitle(people),
        body: STR.controlEffect(
          people,
          machines,
          given.some(({ on }) => on.kind === 'machine'),
        ),
        cancel: STR.back,
        confirm: { label: STR.giveControl, run },
      }}
      onClose={onClose}
    />
  );
}
