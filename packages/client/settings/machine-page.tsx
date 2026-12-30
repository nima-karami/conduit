import type { AgentCli } from '@conduit/workspace/conduit-mcp/install-types';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { Session } from '@conduit/workspace/types';
import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { RemoteAgentSetup } from '../agent-setup/agent-setup-group';
import { machineSpaceName } from '../agent-setup/machine-mcp-api';
import { type BackHandler, McpSection } from '../agent-setup/mcp-section';
import type { ActivityScope } from '../permissions/permissions-activity';
import type { ActivityExceptionSource } from '../permissions/permissions-activity-why';
import type { AssignmentExceptionSeed } from '../permissions/permissions-assignments';
import type { OpenSessionActivity } from '../permissions/session-permissions-details';
import { useDirectory, useNetworkStore } from '../shell/seams';
import { ConfigFileEditor } from './config-file-editor';
import {
  LauncherProblem,
  Launchers,
  ProjectEntries,
  useDraftParts,
  useLaunchers,
} from './sections/agents';
import { RemoteMachine, ResumeAfterLimit } from './sections/machine';
import { ToolsOffHint } from './sections/permissions';
import { SettingsMachineState } from './settings-machine-state';
import type { PermissionsTab, SettingsPageId } from './settings-route';
import { useSettingsTarget, useSettingsTargetDetail } from './settings-target';

export function RemoteSettingsPage({
  page,
  permissionsTab,
  onPermissionsTabChange,
  onOpenLibrary,
  titleRef,
  registerBack,
  onDraftDirty,
  sessions: openSessions,
  activityScope,
  exceptionSeed,
  onExceptionSeedConsumed,
  focusedAgentKey,
  onFocusAgentSpent,
  focusCli,
  onFocusCliSpent,
  onOpenSessionActivity,
  onRelaunchPermissionSession,
  onAddActivityException,
  onOpenMachine,
}: {
  /** Those of this machine, with the ids it uses itself. */
  sessions: Session[];
  activityScope: ActivityScope;
  exceptionSeed: AssignmentExceptionSeed | null;
  onExceptionSeedConsumed?(): void;
  focusedAgentKey?: string;
  onFocusAgentSpent(): void;
  focusCli?: AgentCli;
  onFocusCliSpent(): void;
  onOpenSessionActivity?: OpenSessionActivity;
  onRelaunchPermissionSession?(sessionId: string, generation: number | null): Promise<void>;
  onAddActivityException?(source: ActivityExceptionSource, machineId: string): void;
  page: SettingsPageId;
  permissionsTab: PermissionsTab;
  onPermissionsTabChange(tab: PermissionsTab): void;
  onOpenLibrary(): void;
  titleRef: RefObject<HTMLHeadingElement | null>;
  registerBack(handler: BackHandler | null): void;
  onDraftDirty(dirty: boolean): void;
  onOpenMachine(): void;
}) {
  const target = useSettingsTarget();
  const { hasValues, sessionRules, rulesProblem, reloadRules } = useSettingsTargetDetail();
  const { thisMachine } = useNetworkStore();
  const sessions = useDirectory()?.sessions ?? [];
  const { machine, state } = target;
  const live = machine?.state === 'up' || machine?.state === 'degraded';
  const machineId = machine?.machineId;
  const canLoadLaunchers = live && (state.kind === 'ready' || state.kind === 'readonly');
  const launcherState = useLaunchers(
    target.config,
    machineId ?? null,
    live,
    machineId !== undefined && canLoadLaunchers && (page === 'machine' || page === 'agents'),
  );
  const { launchers, error: launcherError, change: changeLauncher } = launcherState;
  const [agentsDirty, limitsDirty, nameDirty] = useDraftParts(onDraftDirty);
  const gone = machine?.state === 'revoked';
  const [opened, setOpened] = useState(!gone);
  if (!gone && !opened) setOpened(true);
  const controls = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (gone && controls.current?.contains(document.activeElement)) titleRef.current?.focus();
  }, [gone, titleRef]);
  if (!machine) return null;

  const files = state.kind !== 'old';
  // A machine can be out of the directory for a moment, so what was typed for it waits out of sight.
  const content = (
    <div
      ref={controls}
      hidden={gone}
      className={
        page === 'permissions' && !gone
          ? 'settings-machine-page settings-machine-page--mcp'
          : 'settings-machine-page'
      }
    >
      {!gone && <SettingsMachineState target={target} onOpenMachine={onOpenMachine} />}
      {page === 'permissions' && (
        <>
          {!gone && <ToolsOffHint />}
          <McpSection
            tab={state.kind === 'old' && permissionsTab === 'activity' ? 'agents' : permissionsTab}
            mcp={target.mcp}
            machineId={machine.machineId}
            machineName={machine.name}
            policyProblem={rulesProblem}
            onReloadPolicy={reloadRules}
            onDirtyChange={onDraftDirty}
            onTabChange={onPermissionsTabChange}
            onOpenLibrary={onOpenLibrary}
            serverConnected
            activityAvailable={state.kind !== 'old'}
            sessions={openSessions}
            // Before its rules are here no session could take the exception, and the seed would be lost.
            exceptionSeed={state.kind === 'ready' && sessionRules ? exceptionSeed : null}
            onExceptionSeedConsumed={onExceptionSeedConsumed}
            focusedAgentKey={focusedAgentKey}
            onFocusAgentSpent={onFocusAgentSpent}
            onOpenSessionActivity={
              onOpenSessionActivity &&
              ((id, item) => onOpenSessionActivity(qualify(machine.machineId, id), item))
            }
            onRelaunchPermissionSession={
              onRelaunchPermissionSession &&
              ((id, generation) =>
                onRelaunchPermissionSession(qualify(machine.machineId, id), generation))
            }
            onAddActivityException={
              onAddActivityException &&
              ((source) => onAddActivityException(source, machine.machineId))
            }
            sessionRulesWritable={state.kind === 'ready'}
            sessionLabels={Object.fromEntries(
              sessions
                .filter((entry) => entry.machine === machine.machineId)
                .map(({ session, title }) => [session, title]),
            )}
            controllers={(sessionRules?.controllers ?? []).map((controller) =>
              controller.machineId === thisMachine
                ? { ...controller, name: 'This machine' }
                : controller,
            )}
            spaceName={(id) => machineSpaceName(machine.name, sessionRules?.spaces ?? [], id)}
            activityMachines={(sessionRules?.controllers ?? []).map((controller) => ({
              id: controller.machineId,
              name: controller.name,
            }))}
            activityScope={activityScope}
            registerBack={registerBack}
          />
        </>
      )}
      {files && page === 'machine' && hasValues && (
        <RemoteMachine
          agents={launchers?.agents ?? []}
          agentsKnown={launchers !== undefined}
          onDraftDirty={nameDirty}
        />
      )}
      {files && page === 'agents' && (
        <>
          <ToolsOffHint />
          {!gone && (
            <RemoteAgentSetup
              machineId={machine.machineId}
              config={target.config}
              connected={state.kind === 'ready'}
              focusCli={focusCli}
              spendFocus={onFocusCliSpent}
            />
          )}
          {state.kind === 'ready' && (
            <ProjectEntries key={machine.machineId} machineId={machine.machineId} />
          )}
          <ConfigFileEditor file="agents" target={target} onDirtyChange={agentsDirty} />
          <Launchers state={launcherState} live={live} />
          <ConfigFileEditor file="limits" target={target} onDirtyChange={limitsDirty} />
          {hasValues && <ResumeAfterLimit serverConnected />}
        </>
      )}
      {(page === 'agents' || page === 'machine') && launcherError && (
        <LauncherProblem machine={machine.name} error={launcherError} retry={changeLauncher} />
      )}
    </div>
  );
  return (
    <>
      {gone && (
        <div className="settings-machine-page">
          <SettingsMachineState target={target} onOpenMachine={onOpenMachine} />
        </div>
      )}
      {opened && content}
    </>
  );
}
