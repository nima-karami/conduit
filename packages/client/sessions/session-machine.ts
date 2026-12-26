import type { MachineEntry, SessionEntry } from '@conduit/protocol/network/directory';

export function sessionMachine(
  machine: MachineEntry | undefined,
  session: Pick<SessionEntry, 'machineName' | 'online'> | undefined,
) {
  const open = machine?.access === 'locked' ? undefined : machine;
  return {
    name: machine?.name ?? session?.machineName,
    online: open?.online ?? session?.online,
    form: open?.form,
  };
}
