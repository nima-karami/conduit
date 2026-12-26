import type { CloudAnswer } from '@conduit/protocol/network/cloud-api';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { useMemo, useState } from 'react';
import { removingRow } from '../../components/row-removal';
import { AccountDialog, type AccountQuestion } from '../../pages/account-dialog';
import { problem } from '../../pages/entry-page';
import { nameOf } from '../../sharing/access';
import { edited, useCloudValue } from '../../sharing/cloud-values';
import { SHARING_STR } from '../../sharing/sharing-strings';
import { useNetworkStore } from '../../shell/seams';
import { PEOPLE_STR as STR } from './people-strings';
import type { PeopleNetwork } from './use-people';

export type Invite = CloudAnswer<'GET networks/:id/invites'>[number];
type Waiting = NonNullable<Invite['waiting']>;

export const inviteName = (invite: Invite) => invite.waiting?.name ?? invite.email ?? STR.link;

/** The open invites and what can be done with them. Asked for only by someone who manages people. */
export function useInvites(here: PeopleNetwork) {
  const { cloud } = useNetworkStore();
  const id = here.network.id;
  const manages = here.may('people.manage');
  const loaded = useCloudValue(
    useMemo(
      () =>
        manages
          ? (signal: AbortSignal) =>
              cloud.call('GET networks/:id/invites', { params: { id }, signal })
          : null,
      [cloud, id, manages],
    ),
  );
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [question, setQuestion] = useState<AccountQuestion | null>(null);

  async function run(work: Promise<NetworkResult<unknown>>) {
    setError(null);
    const done = await work;
    edited();
    if (!done.ok) setError(problem(done.error, { no_access: STR.notYourInvite }));
  }
  /** Its row in the table (./people-model.ts). */
  const removing = (invite: Invite) => removingRow(`invite:${invite.id}`);
  const answer = (invite: Invite, accept: boolean) =>
    cloud.call('POST networks/:id/invites/:invite/confirm', {
      params: { id, invite: invite.id },
      body: { accept },
    });

  return {
    invites: manages ? (loaded.value ?? []) : [],
    error: error ?? (loaded.error ? problem(loaded.error) : null),
    copied,
    async copyLink(invite: string) {
      setError(null);
      setCopied(null);
      const made = await cloud.call('POST networks/:id/invites/:invite/link', {
        params: { id, invite },
      });
      if (!made.ok) return setError(problem(made.error, { no_access: STR.cantShareAll }));
      await navigator.clipboard.writeText(made.value.url).then(
        () => setCopied(invite),
        () => setError(STR.notCopied),
      );
    },
    cancel: (invite: Invite) => {
      removing(invite);
      void run(
        cloud.call('DELETE networks/:id/invites/:invite', { params: { id, invite: invite.id } }),
      );
    },
    refuse: (invite: Invite) => {
      removing(invite);
      void run(answer(invite, false));
    },
    askLetIn(invite: Invite, waiting: Waiting) {
      const given = invite.shares.flatMap(({ on, level }) => {
        const what = level === 'view' ? null : nameOf(here.directory, on);
        return what?.machine ? [what] : [];
      });
      setQuestion({
        title: STR.letInTitle(waiting.name),
        body: [
          waiting.email,
          ...(given.length > 0
            ? [
                SHARING_STR.controlEffect(
                  [waiting.name],
                  [...new Set(given.flatMap(({ machine }) => machine ?? []))],
                  given.some(({ on }) => on.kind === 'machine'),
                ),
              ]
            : []),
        ].join('\n\n'),
        cancel: SHARING_STR.back,
        confirm: {
          label: STR.letInAction,
          run: async () => {
            const done = await answer(invite, true);
            edited();
            return done;
          },
          own: { no_access: STR.notYourInvite },
        },
      });
    },
    dialog: question && <AccountDialog question={question} onClose={() => setQuestion(null)} />,
  };
}
