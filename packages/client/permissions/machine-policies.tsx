import type { PolicyUiState } from '@conduit/workspace/conduit-mcp/policy-types';
import type { ConfigOp } from '@conduit/workspace/contracts/machine-config';
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import type { Session } from '@conduit/workspace/types';
import { type Dispatch, type SetStateAction, useCallback, useEffect } from 'react';
import { machinePolicy } from '../agent-setup/machine-mcp-api';
import { callsOn } from '../bridge';
import { useLastRead } from '../settings/last-read';
import { useSettingsMachines } from '../settings/settings-machines';
import type { MachineRef } from '../settings/settings-target';

/** What a session's menu and bar show of a policy. Its session ids are the ones this app uses. */
export type SessionPolicy = Pick<
  PolicyUiState,
  'profiles' | 'assignments' | 'sessions' | 'readOnly'
>;
/** Null while a machine hasn't said its rules yet. */
export type MachinePolicies = ReadonlyMap<string, SessionPolicy | null>;
type OnRead = Dispatch<SetStateAction<MachinePolicies>>;

function withMachine(machine: string, policy: PolicyUiState): SessionPolicy {
  return {
    profiles: policy.profiles,
    readOnly: policy.readOnly,
    assignments: policy.assignments.map((entry) =>
      entry.point.kind === 'session'
        ? {
            ...entry,
            point: { ...entry.point, sessionId: qualify(machine, entry.point.sessionId) },
          }
        : entry,
    ),
    sessions: Object.fromEntries(
      Object.entries(policy.sessions).map(([id, row]) => [qualify(machine, id), row]),
    ),
  };
}

function ReadMachinePolicy({ machine, onRead }: { machine: MachineRef; onRead: OnRead }) {
  const { machineId, state } = machine;
  const config = useCallback((op: ConfigOp) => callsOn(machineId).config(op), [machineId]);
  const active = state === 'up' || state === 'degraded';
  const policy = useLastRead(machineId, 'policy', config, active);
  const rules = useLastRead(machineId, 'sessionRules', config, active);
  const current = (policy.problem ?? rules.problem) === null;
  useEffect(() => {
    const read = machinePolicy({
      machine,
      policy: policy.value,
      sessionRules: rules.value,
      current,
    }).policy;
    onRead((all) => new Map(all).set(machineId, read ? withMachine(machineId, read) : null));
  }, [current, machine, machineId, onRead, policy.value, rules.value]);
  useEffect(
    () => () =>
      onRead((all) => {
        const rest = new Map(all);
        rest.delete(machineId);
        return rest;
      }),
    [machineId, onRead],
  );
  return null;
}

/** Keeps the policy of each of the person's other machines that has a session here. */
export function ReadMachinePolicies({
  sessions,
  onRead,
}: {
  sessions: readonly Pick<Session, 'id'>[];
  onRead: OnRead;
}) {
  const used = new Set(sessions.map(({ id }) => split(id).machine));
  return useSettingsMachines()
    .filter(({ machineId }) => used.has(machineId))
    .map((machine) => (
      <ReadMachinePolicy key={machine.machineId} machine={machine} onRead={onRead} />
    ));
}
