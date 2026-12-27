import type { McpThreadView, McpUiState } from '../../../packages/workspace/conduit-mcp/ui-types';
import type {
  LibraryCollection,
  LibraryUiState,
} from '../../../packages/workspace/contracts/library';
import type { StoryHostSpec } from '../host/story-host';
import { agentSetupStatus } from './agents';
import { demoHome } from './base';
import { orchardRequest, orchardThread, workMcpState } from './screens-work';

export const messageClock = Date.parse('2026-01-15T10:00:00Z');
export const attachmentText = 'Orchard inventory\nHoneycrisp: 24 crates\nNorthern Spy: 16 crates\n';
export const catalogueAttachment = {
  attachmentId: 'catalogue-inventory',
  name: 'inventory.txt',
  mime: 'text/plain',
  bytes: attachmentText.length,
  sha256: '0147f9044ce6f4c3687841b7f3435c06ac9b0fd5c72feae056268a136eb00be7',
};
export const catalogueThread: McpThreadView = {
  threadId: orchardThread.threadId,
  guest: false,
  paused: false,
  messages: [
    {
      messageId: 'catalogue-ready',
      threadId: orchardThread.threadId,
      from: 'orchard-1',
      to: ['you'],
      subject: orchardThread.subject,
      kind: 'inform',
      priority: 'normal',
      sentAt: '2026-01-15T09:55:00Z',
      body: 'The catalogue preview reflects the latest inventory.',
      attachments: [catalogueAttachment],
      recipients: { you: { status: 'read', noticeCount: 1, updatedAt: '2026-01-15T09:55:00Z' } },
      expired: false,
      attachmentsExpired: false,
    },
  ],
};
export const endedRequest: typeof orchardRequest = {
  ...orchardRequest,
  state: 'withdrawn',
  withdrawnBy: 'requester',
  withdrawReason: 'The catalogue was superseded.',
  endedAt: '2026-01-15T09:59:00Z',
  waiting: false,
  waitingUntil: null,
};
export const linkedRequest: typeof orchardRequest = {
  ...orchardRequest,
  id: 'preview-review',
  origin: 'orchard-preview',
  machine: 'orchard-preview',
  title: 'Review the packing report',
  remote: { machineName: 'Orchard preview' },
};
/** A timed message Conduit was typing when it stopped. */
export const maybeNotDelivered: typeof orchardRequest = {
  ...orchardRequest,
  id: 'maybe-not-delivered',
  contentKey: 'timed-message:tm-1',
  source: 'scheduler',
  requester: 'conduit',
  kind: 'choose',
  title: 'Maybe not delivered to Catalogue reviewer',
  body: 'Run the tests again and fix what fails',
  options: [{ label: 'Send again' }],
  multi: false,
  waiting: false,
  waitingUntil: null,
};
export const requestList: McpUiState['requests'] = {
  ...workMcpState.requests,
  open: [orchardRequest, linkedRequest],
  ended: [endedRequest],
};
export function messagesHost(
  state:
    | 'populated'
    | 'empty'
    | 'loading'
    | 'error'
    | 'disabled'
    | 'ended'
    | 'maybe-not-delivered' = 'populated',
  attachment: 'text' | 'missing' | 'loading' = 'text',
): StoryHostSpec {
  const enabled = state !== 'disabled';
  return {
    bridge: {
      mcpInstall: {
        async status() {
          return { clis: agentSetupStatus.clis };
        },
        async act() {
          return { ok: false, status: agentSetupStatus.clis[0], errorCode: 'EACCES' };
        },
      },
    },
    messages: [
      {
        type: 'mcp:state',
        state: {
          ...workMcpState,
          enabled,
          storeError: state === 'error' ? 'Could not open the message store.' : null,
          loading: state === 'loading',
          threads: state === 'populated' ? [orchardThread] : [],
          requests:
            state === 'populated'
              ? requestList
              : {
                  ...workMcpState.requests,
                  open: state === 'maybe-not-delivered' ? [maybeNotDelivered] : [],
                  ended: state === 'ended' ? [endedRequest] : [],
                },
        },
      },
    ],
    on: {
      'mcp:thread:get'({ requestId }, emit) {
        if (state === 'loading') return;
        emit({
          type: 'mcp:thread',
          requestId,
          thread: state === 'populated' ? catalogueThread : null,
        });
      },
      'mcp:attachment:get'({ requestId }, emit) {
        if (attachment === 'loading') return;
        emit({
          type: 'mcp:attachment',
          requestId,
          result:
            attachment === 'text'
              ? {
                  ok: true,
                  value: { ...catalogueAttachment, guest: false, base64: btoa(attachmentText) },
                }
              : { ok: false, error: 'not_found' },
        });
      },
    },
  };
}

export const catalogueLibrary: LibraryCollection = {
  id: 'c-7491acbd',
  name: 'Orchard handbook',
  sources: [
    {
      id: 's-14b956af',
      name: 'Release guides',
      kind: 'folder',
      path: `${demoHome}/orchard/docs`,
      exclude: [],
    },
  ],
};
const libraryState: LibraryUiState = {
  config: {
    rev: 1,
    collections: [catalogueLibrary],
    roleCollections: { worker: [catalogueLibrary.id] },
  },
  sources: { 's-14b956af': { state: 'ok', files: 2, capped: false } },
};

const librarySeveral: LibraryUiState = {
  ...libraryState,
  config: {
    ...libraryState.config,
    collections: [
      catalogueLibrary,
      ...['Payment rules', 'Release notes', 'Runbooks', 'Test accounts'].map((name, i) => ({
        ...catalogueLibrary,
        id: `c-several-${i}`,
        name,
      })),
    ],
  },
};

export function libraryHost(state: 'ready' | 'several' | 'empty' | 'loading' | 'error' = 'ready') {
  return {
    bridge: {
      library: {
        async get() {
          if (state === 'loading') return new Promise<never>(() => {});
          if (state === 'error') throw new Error('Could not open the library catalogue.');
          return state === 'empty'
            ? { config: { rev: 1, collections: [], roleCollections: {} }, sources: {} }
            : state === 'several'
              ? librarySeveral
              : libraryState;
        },
        async preview() {
          return {
            ok: true,
            value: [
              { rel: 'release-checklist.md', kind: 'doc' },
              { rel: 'archive.md', kind: 'doc', excluded: 'excluded' },
            ],
          };
        },
        async save(next) {
          return { ok: true, rev: next.rev + 1 };
        },
        async checkSource() {
          return { verdict: 'ok', kind: 'folder', files: 2 };
        },
      },
    },
  } satisfies StoryHostSpec;
}
