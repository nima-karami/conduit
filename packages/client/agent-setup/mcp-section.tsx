import type { Session } from '@conduit/workspace/types';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { type ConduitMcpApi, useConduitMcp } from '../messages/use-conduit-mcp';
import { type ActivityScope, PermissionsActivity } from '../permissions/permissions-activity';
import type { ActivityExceptionSource } from '../permissions/permissions-activity-why';
import type { PermissionController } from '../permissions/permissions-agents-list';
import {
  type AssignmentExceptionSeed,
  PermissionsAssignments,
} from '../permissions/permissions-assignments';
import { PermissionsGrants } from '../permissions/permissions-grants';
import { PermissionsRoles } from '../permissions/permissions-roles';
import type { OpenSessionActivity } from '../permissions/session-permissions-details';
import { MCP_SECTION_STR, MCP_TAB_ORDER, type McpTabId } from './agent-setup-strings';
import { usePermissionMachines } from './use-permission-machines';

export type BackHandler = () => boolean;

export interface McpSectionProps {
  tab: McpTabId;
  mcp?: ConduitMcpApi;
  machineName?: string;
  /** Why there are no permissions to show; empty when the page already says it. */
  policyProblem?: string | null;
  onReloadPolicy?(): void;
  /** A role or an agent's rules are being edited and would be lost by leaving. */
  onDirtyChange?(dirty: boolean): void;
  activityAvailable?: boolean;
  /** Set with `machineName`, for another machine. */
  machineId?: string;
  controllers?: readonly PermissionController[];
  sessionRulesWritable?: boolean;
  sessionLabels?: Readonly<Record<string, string>>;
  spaceName?(id: string): string;
  onTabChange(tab: McpTabId): void;
  onOpenLibrary?(): void;
  settings: ReactNode;
  serverConnected: boolean;
  sessions: Session[];
  exceptionSeed?: AssignmentExceptionSeed | null;
  onExceptionSeedConsumed?(): void;
  focusedAgentKey?: string;
  onFocusAgentSpent?(): void;
  onOpenSessionActivity?: OpenSessionActivity;
  onRelaunchPermissionSession?(sessionId: string, generation: number | null): Promise<void>;
  activityScope: ActivityScope;
  activityMachines?: readonly { id: string; name: string }[];
  onAddActivityException?(source: ActivityExceptionSource): void;
  registerBack(handler: BackHandler | null): void;
}

export function McpSection({
  tab,
  mcp: targetApi,
  machineId,
  machineName,
  policyProblem,
  onReloadPolicy,
  onDirtyChange,
  activityAvailable = true,
  controllers,
  sessionLabels,
  sessionRulesWritable,
  spaceName,
  onTabChange,
  onOpenLibrary,
  settings,
  serverConnected,
  sessions,
  exceptionSeed,
  onExceptionSeedConsumed,
  focusedAgentKey,
  onFocusAgentSpent,
  onOpenSessionActivity,
  onRelaunchPermissionSession,
  activityScope,
  activityMachines,
  onAddActivityException,
  registerBack,
}: McpSectionProps) {
  const localApi = useConduitMcp();
  const mcp = targetApi ?? localApi;
  const tabs = activityAvailable ? MCP_TAB_ORDER : MCP_TAB_ORDER.filter((id) => id !== 'activity');
  const policy = mcp.state?.policy;
  const here = usePermissionMachines(
    machineName === undefined && tab !== 'settings',
    policy?.editToken,
  );
  const machines = controllers ?? here;
  const [failure, setFailure] = useState<string | null>(null);
  const retrying = useRef(false);
  const retrySave = async () => {
    if (retrying.current) return;
    retrying.current = true;
    setFailure(null);
    try {
      const result = await mcp.retryPolicy();
      if (!result) setFailure('The machine did not confirm the change.');
      else if (!result.ok) setFailure(`The change could not be saved (${result.error}).`);
    } catch {
      setFailure('The machine did not confirm the change.');
    } finally {
      retrying.current = false;
    }
  };
  const tabButtons = useRef<Array<HTMLButtonElement | null>>([]);
  const tabsId = useId();
  useEffect(() => () => registerBack(null), [registerBack]);
  return (
    <div className="mcp-section">
      <div className="mcp-section__head">
        {!machineName && (
          <h2 className="mcp-section__title" id={`${tabsId}-title`}>
            {MCP_SECTION_STR.title}
          </h2>
        )}
      </div>
      <div className="mcp-section__tabs" role="tablist" aria-label={MCP_SECTION_STR.tablistLabel}>
        {tabs.map((id, index) => (
          <button
            key={id}
            ref={(node) => {
              tabButtons.current[index] = node;
            }}
            type="button"
            role="tab"
            id={`${tabsId}-${id}`}
            aria-selected={tab === id}
            aria-controls={`${tabsId}-section`}
            tabIndex={tab === id ? 0 : -1}
            className={
              tab === id ? 'mcp-section__tab mcp-section__tab--active' : 'mcp-section__tab'
            }
            onClick={() => onTabChange(id)}
            onKeyDown={(event) => {
              let next: number;
              if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
              else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
              else if (event.key === 'Home') next = 0;
              else if (event.key === 'End') next = tabs.length - 1;
              else return;
              event.preventDefault();
              onTabChange(tabs[next]);
              tabButtons.current[next]?.focus();
            }}
          >
            {MCP_SECTION_STR.tabs[id]}
          </button>
        ))}
      </div>
      <div
        className={
          tab === 'roles' || tab === 'agents'
            ? 'mcp-section__panel mcp-section__panel--split'
            : 'mcp-section__panel'
        }
        role="tabpanel"
        id={`${tabsId}-section`}
        aria-labelledby={`${tabsId}-${tab}`}
      >
        {policyProblem && (tab === 'roles' || tab === 'agents' || tab === 'grants') && (
          <div className="settings-conflict">
            <p role="alert">{policyProblem}</p>
            <button type="button" className="btn btn--sm" onClick={onReloadPolicy}>
              Try again
            </button>
          </div>
        )}
        {machineName && policy && (
          <>
            {policy.saveError && (
              <div className="settings-conflict">
                <p role="alert">{policy.saveError}</p>
                {!policy.readOnly && (
                  <button type="button" className="btn btn--sm" onClick={() => void retrySave()}>
                    Retry saving
                  </button>
                )}
              </div>
            )}
            {failure && <p role="alert">{failure}</p>}
            {policy.backupWarning && policy.backupWarning !== policy.saveError && (
              <p role="status">{policy.backupWarning}</p>
            )}
          </>
        )}
        {tab === 'settings' && settings}
        {tab === 'roles' && (policy || !policyProblem) && (
          <PermissionsRoles
            mcp={mcp}
            serverConnected={serverConnected}
            sessions={sessions}
            registerBack={registerBack}
            onViewAgents={() => onTabChange('agents')}
            onOpenLibrary={onOpenLibrary}
            libraryHere={targetApi === undefined}
            machineName={machineName}
            controllers={machines}
            sessionLabels={sessionLabels}
            onDirtyChange={onDirtyChange}
          />
        )}
        {(tab === 'agents' || tab === 'grants') &&
          !policy &&
          !policyProblem &&
          policyProblem !== '' && <p>Loading permissions…</p>}
        {tab === 'agents' && policy && (
          <PermissionsAssignments
            policy={policy}
            machineName={machineName}
            controllers={machines}
            sessionLabels={sessionLabels}
            sessionRulesWritable={sessionRulesWritable}
            spaceName={spaceName}
            sessions={sessions}
            exceptionSeed={exceptionSeed}
            onExceptionSeedConsumed={onExceptionSeedConsumed}
            mcp={mcp}
            serverConnected={serverConnected}
            focusAgentKey={focusedAgentKey}
            onFocusAgentSpent={onFocusAgentSpent}
            onOpenActivity={onOpenSessionActivity}
            onDirtyChange={onDirtyChange}
            onRelaunch={onRelaunchPermissionSession}
            registerBack={registerBack}
          />
        )}
        {tab === 'grants' && policy && (
          <PermissionsGrants
            policy={serverConnected ? policy : { ...policy, readOnly: true }}
            controllers={machines}
            spaceName={spaceName}
            grantLifecycle={mcp.grantLifecycle}
          />
        )}
        {tab === 'activity' && (
          <PermissionsActivity
            key={JSON.stringify([
              activityScope.sessionId,
              activityScope.machineId,
              activityScope.item,
            ])}
            sessionId={activityScope.sessionId}
            machineId={activityScope.machineId}
            runsOn={machineId}
            item={activityScope.item}
            sessions={sessions.map((s) => ({ id: s.id, name: s.name }))}
            machines={
              activityMachines ?? machines?.map(({ machineId: id, name }) => ({ id, name }))
            }
            getActivity={mcp.getActivity}
            getActivityRow={machineName ? undefined : mcp.getActivityRow}
            allowOnce={mcp.allowOnce}
            onAddException={onAddActivityException}
            registerBack={registerBack}
          />
        )}
      </div>
    </div>
  );
}
