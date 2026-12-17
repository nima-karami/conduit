import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { Session } from '../../src/types';
import { MCP_STR, MCP_TAB_ORDER, type McpTabId } from '../conduit-mcp-strings';
import { type ConduitMcpApi, useConduitMcp } from '../use-conduit-mcp';
import { ConfirmDialog } from './confirm-dialog';
import { ConflictLine } from './conflict-line';
import { type ActivityScope, PermissionsActivity } from './permissions-activity';
import type { ActivityExceptionSource } from './permissions-activity-why';
import type { PermissionController } from './permissions-agents-list';
import { type AssignmentExceptionSeed, PermissionsAssignments } from './permissions-assignments';
import { PermissionsGrants } from './permissions-grants';
import { PermissionsRoles } from './permissions-roles';

import type { OpenSessionActivity } from './session-permissions-details';

export type BackHandler = () => boolean;

export interface McpSectionProps {
  tab: McpTabId;
  mcp?: ConduitMcpApi;
  machineName?: string;
  activityAvailable?: boolean;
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
  activityMachines: readonly { id: string; name: string }[];
  onAddActivityException?(source: ActivityExceptionSource): void;
  registerBack(handler: BackHandler | null): void;
}

export function McpSection({
  tab,
  mcp: targetApi,
  machineName,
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
  const remote = machineName ? policy?.machines[0] : undefined;
  const [nativeReviewToken, setNativeReviewToken] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const resolving = useRef(false);
  const action = async (kind: 'discard' | 'reapply' | 'retry-save', consent = false) => {
    if (!remote || resolving.current) return;
    resolving.current = true;
    setFailure(null);
    try {
      const result = await mcp.remotePolicy(
        remote.machineId,
        kind,
        remote.policy.editToken,
        consent || undefined,
      );
      if (!result) setFailure('The machine did not confirm the change.');
      else if (!result.ok) setFailure(`The change could not be saved (${result.error}).`);
    } catch {
      setFailure('The machine did not confirm the change.');
    } finally {
      resolving.current = false;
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
            {MCP_STR.sections.title}
          </h2>
        )}
        <p className="mcp-section__sub">{MCP_STR.sections.subtitle}</p>
      </div>
      <div className="mcp-section__tabs" role="tablist" aria-label={MCP_STR.sections.tablistLabel}>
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
            {MCP_STR.sections.tabs[id]}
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
        {remote && machineName && (
          <>
            {remote.policy.saveError && (
              <div className="settings-conflict">
                <p role="alert">{remote.policy.saveError}</p>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => void action('retry-save')}
                >
                  Retry saving
                </button>
              </div>
            )}
            {failure && <p role="alert">{failure}</p>}
            {remote.policy.backupWarning && <p role="status">{remote.policy.backupWarning}</p>}
            {remote.status === 'applied' && <p role="status">Rules applied</p>}
            {remote.status === 'waiting' && <p role="status">Waiting for {machineName}</p>}
            {remote.status === 'pushing' && <p role="status">Saving on {machineName}…</p>}
            {remote.status === 'conflict' && (
              <ConflictLine
                machine={machineName}
                state={{
                  kind: 'stale',
                  current: null,
                  onApplyMine: () => {
                    if (remote.nativeReviewRequired) setNativeReviewToken(remote.policy.editToken);
                    else void action('reapply');
                  },
                  onUseTheirs: () => void action('discard'),
                }}
              />
            )}
            {remote.status === 'refused' && (
              <ConflictLine
                machine={machineName}
                state={{
                  kind: 'unsaved',
                  message: remote.refusal ?? `${machineName} refused the change.`,
                  onTryAgain: () => void action('reapply'),
                }}
              />
            )}
            {nativeReviewToken === remote.policy.editToken && (
              <ConfirmDialog
                state={{
                  title: `Apply launch permission changes on ${machineName}?`,
                  message: `These rules can change the native approval mode when agents launch on ${machineName}.`,
                  confirmLabel: 'Apply changes',
                  focusCancel: true,
                  onConfirm: () => void action('reapply', true),
                }}
                onClose={() => setNativeReviewToken(null)}
              />
            )}
          </>
        )}
        {tab === 'settings' && settings}
        {tab === 'roles' && (
          <PermissionsRoles
            mcp={mcp}
            portableEditToken={remote?.policy.editToken}
            serverConnected={serverConnected}
            sessions={sessions}
            registerBack={registerBack}
            onViewAgents={() => onTabChange('agents')}
            onOpenLibrary={onOpenLibrary}
          />
        )}
        {(tab === 'agents' || tab === 'grants') && !policy && <p>Loading permissions…</p>}
        {tab === 'agents' && policy && (
          <PermissionsAssignments
            policy={policy}
            machineName={machineName}
            controllers={controllers}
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
            onRelaunch={onRelaunchPermissionSession}
            registerBack={registerBack}
          />
        )}
        {tab === 'grants' && policy && (
          <PermissionsGrants
            policy={serverConnected ? policy : { ...policy, readOnly: true }}
            remoteGrants={remote?.grants}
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
            item={activityScope.item}
            sessions={sessions.map((s) => ({ id: s.id, name: s.name }))}
            machines={activityMachines}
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
