import type { HostToWebview, WebviewToHost } from '../protocol';
import type { EngineMessage } from './host-rules';

type Request = Extract<WebviewToHost, { requestId?: string | number }>;
/** `mcp:uiResult` is itself an answer: its id is the engine's question. */
export type WorkbenchRequest = Exclude<Extract<Request['type'], EngineMessage>, 'mcp:uiResult'>;
type Reply = Extract<HostToWebview, { requestId?: string | number }>['type'];

/** Every engine request that carries an id has a result the calling window can settle. */
export const WORKBENCH_REPLIES = {
  openRepo: 'openRepo:result',
  'term:submit': 'term:submitted',
  readFile: 'fileContent',
  'launcher:addCustom': 'launcher:added',
  'folder:probe': 'folder:probeResult',
  'launch:preview': 'launch:previewResult',
  'brief:probe': 'brief:probed',
  'brief:agentPreview': 'brief:agentPreviewed',
  'session:addRoot': 'session:opResult',
  'session:removeRoot': 'session:opResult',
  'session:relaunchBatch': 'session:relaunchBatchResult',
  'session:reparent': 'session:opResult',
  'session:cancelMove': 'session:opResult',
  'session:setHome': 'session:opResult',
  'session:locateFolder': 'session:locateResult',
  'session:addDirsToAgent': 'agentScope:result',
  'session:restart': 'agentScope:result',
  'session:setProject': 'session:opResult',
  'project:create': ['project:created', 'project:opResult'],
  'project:deletePreview': 'project:deletePreviewResult',
  'project:delete': 'session:opResult',
  'git:history': 'git:historyResult',
  'git:commitDiff': 'git:commitDiffResult',
  'git:headBlob': 'git:headBlobResult',
  'git:rangeDiff': 'git:rangeDiffResult',
  'review:setNotes': 'review:writeResult',
  'review:setMark': 'review:writeResult',
  'mcp:compose': 'mcp:sent',
  'mcp:markAllRead': 'mcp:markAllReadResult',
  'mcp:thread:get': 'mcp:thread',
  'mcp:attachment:get': 'mcp:attachment',
  'mcp:requestAnswer': 'mcp:requestResult',
  'mcp:personMessage': 'mcp:personMessageResult',
  'mcp:permissionAnswer': 'mcp:permissionResult',
  'mcp:activity:get': 'mcp:activity',
  'mcp:activity:lookup': 'mcp:activity:row',
  'mcp:preview': 'mcp:previewResult',
  'mcp:replay': 'mcp:replayResult',
  'mcp:ownerPermissions:get': 'mcp:ownerPermissions',
  'mcp:linkCodexThread': 'mcp:codexPostureResult',
  'mcp:codexPostureQuery': 'mcp:codexPostureResult',
  'mcp:saveAssignment': 'mcp:policyEditResult',
  'mcp:saveProfile': 'mcp:policyEditResult',
  'mcp:deleteProfile': 'mcp:policyEditResult',
  'mcp:reviewLocalPolicy': 'mcp:reviewLocalPolicyResult',
  'mcp:policyRetry': 'mcp:policyEditResult',
  'mcp:acknowledgeMigration': 'mcp:policyEditResult',
  'mcp:grantLifecycle': 'mcp:grantLifecycleResult',
  'mcp:allowOnce': 'mcp:policyResult',
  'git:resolveRange': 'git:resolveRangeResult',
  rename: 'session:opResult',
  kill: 'session:opResult',
  updateServerSettings: 'serverSettings:result',
  contentSearch: 'contentSearchResults',
  resolvePathToken: 'resolvePathTokenResult',
  'git:refs': 'git:refsResult',
  'md:image': 'md:imageResult',
  resolveModule: 'resolveModuleResult',
  'html:canPreview': 'html:canPreviewResult',
} as const satisfies Record<WorkbenchRequest, Reply | readonly Reply[]>;

export function isWorkbenchRequest(type: string): type is WorkbenchRequest {
  return Object.hasOwn(WORKBENCH_REPLIES, type);
}

export function reviewWriteId(message: WebviewToHost): number | undefined {
  if (message.type === 'review:setNotes' || message.type === 'review:setMark')
    return message.requestId;
}
