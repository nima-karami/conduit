import type { Role } from '@conduit/protocol/network/access';
import { useState } from 'react';
import { removingRow } from '../../components/row-removal';
import { AccountDialog, type AccountQuestion } from '../../pages/account-dialog';
import { problem } from '../../pages/entry-page';
import type { Person } from '../../sharing/access';
import { edited } from '../../sharing/cloud-values';
import { LeavingEffect } from '../../sharing/leaving-effect';
import { NETWORK_STR } from '../../sharing/sharing-strings';
import { useNetworkStore } from '../../shell/seams';
import { PEOPLE_STR as STR } from './people-strings';
import { roleLoss } from './role-loss';
import type { PeopleNetwork } from './use-people';

/** Giving someone another role and removing them, with what is asked first. */
export function useRoleChange(here: PeopleNetwork, onRemoved: (person: Person) => void) {
  const { cloud } = useNetworkStore();
  const { network } = here;
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState<AccountQuestion | null>(null);

  /** When the role is no longer what they saw, the question asks about it as it is now. */
  async function giveRole(them: Person, held: Role, next: Role, changed?: string) {
    const done = await cloud.call('PATCH networks/:id/people/:person', {
      params: { id: network.id, person: them.id },
      body: { role: next.id, revision: next.revision },
    });
    edited();
    if (done.ok || done.error !== 'conflict') return done;
    const now = await cloud.call('GET networks/:id/roles', { params: { id: network.id } });
    if (!now.ok) return now;
    const fresh = (role: Role) => now.value.find(({ id }) => id === role.id) ?? role;
    askRole(them, fresh(held), fresh(next), changed);
    return done;
  }
  function askRole(them: Person, held: Role, next: Role, changed?: string) {
    const loss = roleLoss(them.name, held, next);
    setQuestion({
      title: STR.changeRoleTitle(them.name, next.name),
      body: (
        <LeavingEffect network={network.id} person={them.id}>
          {(effect) =>
            [...(changed ? [changed] : []), ...roleLoss(them.name, held, next, effect)].join('\n')
          }
        </LeavingEffect>
      ),
      confirm: {
        label: STR.changeRole,
        danger: loss.length > 0,
        own: { conflict: STR.roleChanged(next.name) },
        run: () => giveRole(them, held, next),
      },
    });
  }

  return {
    error,
    async changeRole(them: Person, held: Role, next: Role) {
      setError(null);
      if (roleLoss(them.name, held, next).length > 0) return askRole(them, held, next);
      const done = await giveRole(them, held, next, STR.roleChanged(next.name));
      if (!done.ok && done.error !== 'conflict') setError(problem(done.error));
    },
    askRemove(them: Person) {
      setQuestion({
        title: STR.removeTitle(them.name),
        body: (
          <LeavingEffect network={network.id} person={them.id}>
            {(effect) =>
              `${STR.removeEffect(them.name)} ${NETWORK_STR.machinesLeave(them.name, effect)}`
            }
          </LeavingEffect>
        ),
        confirm: {
          label: STR.removeAction,
          danger: true,
          run: async () => {
            removingRow(them.id);
            const done = await cloud.call('DELETE networks/:id/people/:person', {
              params: { id: network.id, person: them.id },
            });
            edited();
            if (done.ok) onRemoved(them);
            return done;
          },
        },
      });
    },
    dialog: question && <AccountDialog question={question} onClose={() => setQuestion(null)} />,
  };
}
