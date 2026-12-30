import type { Session } from '../types';

export type AgentNode = Pick<
  Session,
  'id' | 'name' | 'home' | 'roots' | 'status' | 'createdAt' | 'lastActiveAt'
> &
  Partial<
    Pick<
      Session,
      | 'projectId'
      | 'busy'
      | 'attentionReason'
      | 'stuckReason'
      | 'completions'
      | 'seenCompletions'
      | 'statusText'
      | 'blockedStatusText'
      | 'finishedMessage'
      | 'openedBy'
      | 'treeParentId'
    >
  > & {
    remote?: { machineId: string; machineName: string; offline: boolean };
  };
