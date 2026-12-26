import { pointKey } from '@conduit/workspace/conduit-mcp/policy-profiles';
import type { PolicyUiState } from '@conduit/workspace/conduit-mcp/policy-types';
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import { type ComponentProps, useMemo, useRef } from 'react';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { pushToast } from '../overlays/toast-store';
import {
  SettingsTargetProvider,
  useSettingsTarget,
  useSettingsTargetDetail,
} from '../settings/settings-target';
import { WorkspacePermissions } from './workspace-permissions';

type Drawer = ComponentProps<typeof WorkspacePermissions>;
type DrawerProps = Pick<
  Drawer,
  | 'sessions'
  | 'mcp'
  | 'serverConnected'
  | 'onOpenActivity'
  | 'onRelaunch'
  | 'stage'
  | 'opener'
  | 'behind'
  | 'onClose'
  | 'onOpenInSettings'
> & {
  sessionId: string;
  onSaving(running: boolean): void;
  /** This computer's. A session elsewhere is under the policy of its own machine. */
  policy: PolicyUiState | undefined;
};

export function SessionDrawer({ sessionId, policy, ...props }: DrawerProps) {
  const { machine, id } = split(sessionId);
  const name = props.sessions.find((session) => session.id === sessionId)?.name ?? id;
  if (machine !== null)
    return (
      <SettingsTargetProvider machineId={machine} loadMcp>
        <OnMachine {...props} machineId={machine} id={id} name={name} />
      </SettingsTargetProvider>
    );
  return (
    policy && (
      <TrackedDrawer
        {...props}
        name={name}
        policy={policy}
        agentKey={pointKey({ kind: 'session', sessionId: id })}
      />
    )
  );
}

function OnMachine({
  machineId,
  id,
  sessions,
  onOpenActivity,
  onRelaunch,
  ...props
}: Omit<DrawerProps, 'sessionId' | 'policy'> & { machineId: string; id: string; name: string }) {
  const { machine, mcp, state } = useSettingsTarget();
  const { rulesProblem } = useSettingsTargetDetail();
  const policy = mcp.state?.policy;
  if (!machine || !policy?.sessions[id]) return null;
  return (
    <TrackedDrawer
      {...props}
      machineName={machine.name}
      unreadable={state.kind === 'readonly' ? state.reason : rulesProblem || undefined}
      mcp={mcp}
      policy={policy}
      // Whether that machine answers is in its policy, as `readOnly`.
      serverConnected
      agentKey={pointKey({ kind: 'session', sessionId: id })}
      sessions={sessions.flatMap((session) => {
        const at = split(session.id);
        return at.machine === machineId ? [{ ...session, id: at.id }] : [];
      })}
      onOpenActivity={(session, item) => onOpenActivity(qualify(machineId, session), item)}
      onRelaunch={(session, generation) => onRelaunch(qualify(machineId, session), generation)}
    />
  );
}

/** Reports what becomes of a save once its drawer is no longer the one on screen. */
function TrackedDrawer({
  name,
  onSaving,
  mcp,
  ...props
}: Drawer & { name: string; onSaving(running: boolean): void }) {
  const latest = useRef({ mcp, onSaving, behind: props.behind, name });
  latest.current = { mcp, onSaving, behind: props.behind, name };
  const saveAssignment = useMemo<ConduitMcpApi['saveAssignment']>(
    () =>
      async (...asked) => {
        latest.current.onSaving(true);
        const unsaved = () => {
          if (latest.current.behind)
            pushToast({
              message: `Permissions of ${latest.current.name} weren’t saved.`,
              variant: 'error',
            });
        };
        try {
          const result = await latest.current.mcp.saveAssignment(...asked);
          if (!result?.ok && result?.error !== 'canceled') unsaved();
          return result;
        } catch (error) {
          unsaved();
          throw error;
        } finally {
          latest.current.onSaving(false);
        }
      },
    [],
  );
  return <WorkspacePermissions {...props} mcp={{ ...mcp, saveAssignment }} />;
}
