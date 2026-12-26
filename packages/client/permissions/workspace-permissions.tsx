import type { PolicyUiState } from '@conduit/workspace/conduit-mcp/policy-types';
import type { Session } from '@conduit/workspace/types';
import { useCallback, useRef } from 'react';
import type { BackHandler } from '../agent-setup/mcp-section';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { useOverlayEntry } from '../overlays/use-overlay-entry';
import { type AgentStage, PermissionsAssignments } from './permissions-assignments';
import type { OpenSessionActivity } from './session-permissions-details';

function EscapeCloses({ onEscape }: { onEscape(): void }) {
  useOverlayEntry('panel', onEscape);
  return null;
}

export function WorkspacePermissions({
  policy,
  sessions,
  mcp,
  serverConnected,
  machineName,
  unreadable,
  behind = false,
  agentKey,
  stage,
  opener,
  onClose,
  onOpenInSettings,
  onOpenActivity,
  onRelaunch,
}: {
  policy: PolicyUiState;
  sessions: Session[];
  mcp: ConduitMcpApi;
  serverConnected: boolean;
  /** Set for a session on another machine. */
  machineName?: string;
  /** Why that machine's newest rules can't be read. */
  unreadable?: string;
  /** Another drawer is on screen; this one only finishes its save. */
  behind?: boolean;
  agentKey: string;
  stage?: AgentStage;
  opener?: HTMLElement;
  onClose(): void;
  onOpenInSettings(): void;
  onOpenActivity: OpenSessionActivity;
  onRelaunch(sessionId: string, generation: number | null): Promise<void>;
}) {
  const stepBack = useRef<BackHandler | null>(null);
  const registerBack = useCallback((handler: BackHandler | null) => {
    stepBack.current = handler;
  }, []);
  return (
    <div className="workspace-permissions__content" hidden={behind}>
      {!behind && (
        <EscapeCloses
          onEscape={() => {
            if (!stepBack.current?.()) onClose();
          }}
        />
      )}
      <PermissionsAssignments
        policy={policy}
        sessions={sessions}
        mcp={mcp}
        serverConnected={serverConnected}
        machineName={machineName}
        unreadable={unreadable}
        focusAgentKey={agentKey}
        focusAgentStage={stage}
        registerBack={registerBack}
        workspace={{ opener, onClose, onOpenInSettings }}
        onOpenActivity={onOpenActivity}
        onRelaunch={onRelaunch}
      />
    </div>
  );
}
